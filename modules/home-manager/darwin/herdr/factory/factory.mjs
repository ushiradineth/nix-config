#!/usr/bin/env node
// factory: one manager agent per project, workers in git worktrees, all in Herdr terminals.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HERE = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
const expand = (p) => path.resolve(p.replace(/^~(?=\/|$)/, homedir()));
const config = JSON.parse(fs.readFileSync(process.env.FACTORY_CONFIG ?? path.join(HERE, "config.json"), "utf8"));
const PROJECTS = expand(config.projectsDir);
const WORKSPACES = expand(config.workspacesDir);
const STATE = expand(config.stateDir);
const APP = expand(config.appDir ?? "~/.config/herdr-app");
const REPORT = ".factory-report.md";
const SELF = "factory";

class Refusal extends Error {}
const refuse = (message) => { throw new Refusal(message); };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const say = (text) => process.stdout.write(`${text}\n`);
const quote = (word) => (/^[\w.,:/@-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);

function exec(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 << 20, ...options });
  if (r.error) refuse(`${cmd}: ${r.error.message}`);
  return { code: r.status, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}
function must(cmd, args, options) {
  const r = exec(cmd, args, options);
  if (r.code !== 0) refuse(`${cmd} ${args.slice(0, 4).join(" ")} failed: ${r.err || r.out}`);
  return r.out;
}
const git = (cwd, ...args) => must("git", ["-C", cwd, ...args]);

// ---- state: one file per project, changed only inside mutate()

const stateDir = (project) => path.join(STATE, project);
const stateFile = (project) => path.join(stateDir(project), "state.json");
const load = (project) => {
  try { return JSON.parse(fs.readFileSync(stateFile(project), "utf8")); }
  catch (e) { if (e.code === "ENOENT") refuse(`No project "${project}".`); throw e; }
};
function save(state) {
  const file = stateFile(state.project), tmp = `${file}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file);
}
function withLock(project, fn, name = "lock") {
  const lock = path.join(stateDir(project), name);
  for (let tries = 0; ; tries++) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: "wx" }); break; }
    catch (e) {
      if (e.code !== "EEXIST") throw e;
      let pid = 0;
      try { pid = Number(fs.readFileSync(lock, "utf8")); } catch {}
      let alive = true;
      if (pid) try { process.kill(pid, 0); } catch { alive = false; }
      if (!alive) { fs.rmSync(lock, { force: true }); continue; }
      if (tries > 200) refuse(name !== "merge.lock" ? `${project || "Home"} is locked by process ${pid}.` : `Another merge is running in ${project}. Try again when it is done.`);
      sleep(50);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { force: true }); }
}
const mutate = (project, fn) => withLock(project, () => {
  const state = load(project);
  const result = fn(state);
  state.updated = Date.now();
  save(state);
  return result;
});
const projects = () => fs.existsSync(STATE)
  ? fs.readdirSync(STATE).filter((p) => fs.existsSync(stateFile(p))) : [];

function currentProject(explicit) {
  if (explicit) return explicit;
  if (process.env.FACTORY_PROJECT) return process.env.FACTORY_PROJECT;
  const cwd = fs.realpathSync(process.cwd());
  const inside = (dir) => cwd === dir || cwd.startsWith(dir + path.sep);
  return projects().find((p) => inside(load(p).repo) || inside(path.join(WORKSPACES, p)))
    ?? refuse("Not in a factory project. Pass --project <name>.");
}
const taskOf = (state, id) => state.tasks.find((t) => t.id === id) ?? refuse(`No task "${id}" in ${state.project}.`);
const expectOpen = (task) => { if (task.archived) refuse(`${task.id} is archived. Bring it back first: ${SELF} unarchive ${task.id}`); };
const expectStatus = (task, ...allowed) => {
  expectOpen(task);
  if (!allowed.includes(task.status)) refuse(`${task.id} is ${task.status}; this needs ${allowed.join(" or ")}.`);
};
// The lead manager, then the ones hired for a responsibility of their own. A task belongs to the
// manager that added it (task.manager; none: the lead), and its agents report there.
const LEAD = "manager";
const managersOf = (state) => [{ id: LEAD, ...state.manager }, ...(state.managers ?? [])];
const managerRef = (state, id) => (!id || id === LEAD ? state.manager : state.managers?.find((m) => m.id === id)
  ?? refuse(`No manager "${id}" in ${state.project}. There is: ${managersOf(state).map((m) => m.id).join(", ")}.`));
// Where a task's work lands: the project's own repository, or another one attached to it (task.repo).
const homeOf = (state, id) => {
  if (!id) return { repo: state.repo, main: state.main, check: state.check };
  return state.repos?.find((r) => r.id === id) ?? refuse(`No repository "${id}" in ${state.project}. Attached: ${(state.repos ?? []).map((r) => r.id).join(", ") || "none"}.`);
};
const ownerOf = (task) => task.manager ?? LEAD;
const titleOf = (manager) => manager.title ?? "Manager";
// The manager whose terminal this runs in; null for the person and for workers.
const caller = (state, terminal = process.env.HC_TERMINAL_ID) => (terminal ? managersOf(state).find((m) => m.terminal === terminal)?.id ?? null : null);
const chosenManager = (state, values) => { const id = values.manager ?? caller(state) ?? LEAD; managerRef(state, id); return id; };
const cleanTitle = (text) => {
  const title = text?.trim().replace(/\s+/g, " ");
  return title && title.length <= 32 ? title : refuse("A job title is 1 to 32 characters.");
};
const worktree = (project, id) => path.join(WORKSPACES, project, id);

// ---- terminals

const hcJson = (command, ...args) => JSON.parse(must("hc", [command, "--json", ...args]));
const liveTerminals = () => new Map(hcJson("ls").terminals.map((t) => [t.address, t]));
const wordOf = (t) => (typeof t?.status === "string" ? t.status : t?.status?.state) ?? null;
const RESTING = new Set(["done", "idle"]);
const kill = (terminal) => { if (terminal) { exec("hc", ["kill", terminal]); exec("hc", ["rm", terminal]); } };

// Each task has at most one agent that can be running: its reviewer in review, else its worker.
const agentOf = (task) => (task.status === "review" ? task.reviewer : task.status === "working" ? task.terminal : null);
const slotOf = (task) => (task.status === "review" ? "reviewer" : "terminal");
const active = (state, live) => state.tasks.filter((t) => {
  if (t.launching) return true;
  const terminal = live.get(agentOf(t));
  return terminal && !RESTING.has(wordOf(terminal)) && !cutOff(state.project, t, slotOf(t), live);
});
function expectSlot(state, live, id) {
  const busy = active(state, live).filter((t) => t.id !== id);
  if (busy.length >= state.maxWorkers) refuse(`${state.maxWorkers} agents are already working (${busy.map((t) => t.id).join(", ")}). Wait for one.`);
}

// The folder a trust prompt asks about must be exactly the repo factory made.
export function trustKey(screen, repo) {
  const flat = screen.replace(/\s+/g, "");
  const named = ["Openedfrom", "Filesherecan", "Trustthisfolder?"].some((next) => flat.includes(repo.replace(/\s+/g, "") + next));
  if (!named) return null;
  const selected = screen.split("\n").find((l) => /^\s*[❯›]/.test(l)) ?? "";
  if (/Yes, I trust/.test(selected) || /Trust and continue/.test(selected)) return "enter";
  if (/No, exit/.test(selected)) return "down";
  return null;
}
function settle(terminal, repo) {
  const until = Date.now() + 45_000;
  while (Date.now() < until) {
    const t = hcJson("get", terminal);
    if (t.state !== "live") refuse(`The agent exited on start:\n${exec("hc", ["read", terminal, "--lines", "30"]).out}`);
    const waiting = wordOf(t) === "blocked" || t.records?.["startup/trust"]?.state === "blocked";
    if (waiting) {
      const key = trustKey(exec("hc", ["read", terminal, "--lines", "0"]).out, repo);
      if (!key) return "blocked";
      exec("hc", ["keys", terminal, key]);
    } else if (t.turn > 0 || ["working", "done"].includes(wordOf(t))) return "started"; // idle before turn 1: still booting
    sleep(700);
  }
  return "unconfirmed";
}

function claudeSettings(project, extra = {}) {
  // Claude Code hands its status line the plan's limits; the shell keeps a failure here out of the session.
  const record = `${quote(path.join(HERE, "factory.mjs"))} limits record 2>/dev/null || true`;
  return JSON.stringify({ permissions: {
    allow: ["Bash(factory *)", "Bash(hc read *)", "Bash(hc send *)", "Bash(hc get *)", "Bash(hc ls *)"],
    ask: ["Bash(git push *)", "Bash(gh *)", "Bash(npm publish *)", "Bash(pnpm publish *)", "Bash(vercel *)", "Bash(wrangler *)"],
    additionalDirectories: [path.join(WORKSPACES, project), stateDir(project), IMAGES],
    ...extra,
  }, statusLine: { type: "command", command: record } });
}
// What runs a task: its role, with the model and effort set on the task itself if any.
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
function runsAs({ role: name, model, effort }) {
  const role = config.roles[name];
  if (!role || ["manager", "reviewer"].includes(name)) refuse(`Role "${name}" can't take tasks.`);
  if (model !== undefined) {
    if (!/^[A-Za-z0-9][\w.:[\]-]*$/.test(model)) refuse(`Not a model name: ${model}`);
    const maker = /^(claude|opus|sonnet|haiku|fable)/.test(model) ? "claude" : /^(gpt|codex|o\d)/.test(model) ? "codex" : role.cli;
    if (maker !== role.cli) refuse(`${name} runs ${role.cli}, which has no ${model}. Pick a role that runs ${maker} too: --role r`);
  }
  if (effort !== undefined && !EFFORTS.includes(effort)) refuse(`Effort: ${EFFORTS.join(", ")}.`);
  return { ...role, model: model ?? role.model, effort: effort ?? role.effort };
}
// A task's role, model and effort after --role, --model and --effort. A new role starts from its own settings.
function setRunner(task, { role, model, effort }) {
  if (role !== undefined) { task.role = role; delete task.model; delete task.effort; }
  if (model !== undefined) task.model = model;
  if (effort !== undefined) task.effort = effort;
  return runsAs(task);
}
const runnerText = (task) => [task.repo && `in ${task.repo}:`, task.role, task.model, task.effort].filter(Boolean).join(" ");

function agentArgv(role, project, prompt, session) {
  if (role.cli === "claude") return ["claude", "--session-id", session, "--model", role.model, "--effort", role.effort, "--permission-mode", "auto",
    "--settings", claudeSettings(project), prompt];
  if (role.cli === "codex") return ["codex", "--no-daemon", "-m", role.model, "-s", "workspace-write", "-a", "never",
    "-c", `model_reasoning_effort="${role.effort}"`, "-c", "sandbox_workspace_write.network_access=true", prompt];
  return refuse(`Unknown cli "${role.cli}" in config.json.`);
}
const fill = (name, values) => fs.readFileSync(path.join(HERE, "prompts", `${name}.md`), "utf8")
  .replace(/\{\{(\w+)\}\}/g, (_, key) => values[key] ?? refuse(`Prompt ${name}.md wants {{${key}}}.`));

// Reserves a slot and a run, starts the agent, then records it. Undone if it doesn't start.
// retiring runs right before the agent already in the slot is killed, and can still refuse.
function launch(project, id, field, role, promptName, nextStatus, extra = {}, retiring = () => {}) {
  let before;
  const state = mutate(project, (s) => {
    const task = taskOf(s, id), live = liveTerminals();
    if (!live.has(managerRef(s, task.manager).terminal)) refuse(`${id}'s manager isn't running. Run: ${SELF} open ${project}`);
    expectSlot(s, live, id);
    if (s.runs >= s.maxRuns) refuse(`This project has used its ${s.maxRuns} agent launches. Ask the person before raising it: ${SELF} limit --runs <n>`);
    before = task.status;
    task.launching = true;
    task.launches = (task.launches ?? 0) + 1;
    s.runs++;
    return s;
  });
  const task = taskOf(state, id), cwd = worktree(project, id), at = homeOf(state, task.repo), boss = managerRef(state, task.manager).terminal;
  const name = `${project}-${id}${field === "reviewer" ? "-r" : ""}`;
  // Where the agent's own log will be: Claude is given its session id, Codex is found by folder and time.
  const session = { cli: role.cli, id: role.cli === "claude" ? randomUUID() : undefined, at: Date.now() };
  let terminal;
  try {
    retiring();
    kill(task[field]);
    const prompt = fill(promptName, { project, id, title: task.title, spec: task.spec, manager: boss,
      report: REPORT, base: at.main, check: at.check ?? "none set", ...extra });
    terminal = hcJson("run", "--bg", "--no-notify", "--name", name, "--parent", boss, "--cwd", cwd,
      "--label", `factory.project=${project}`, "--label", `factory.task=${id}`, "--", ...agentArgv(role, project, prompt, session.id)).address;
    const outcome = settle(terminal, at.repo);
    mutate(project, (s) => {
      const t = taskOf(s, id);
      Object.assign(t, { launching: false, status: nextStatus, [field]: terminal, sessions: { ...t.sessions, [field]: { terminal, ...session } }, since: Date.now() });
    });
    return { terminal, outcome };
  } catch (e) {
    kill(terminal);
    mutate(project, (s) => { Object.assign(taskOf(s, id), { launching: false, status: before, launches: taskOf(s, id).launches - 1 }); s.runs--; });
    throw e;
  }
}

// ---- limits: what is used of each plan, as Claude Code and Codex last reported it

const WINDOWS = { five_hour: { short: "5h", name: "5-hour", minutes: 300 }, seven_day: { short: "week", name: "weekly", minutes: 10080 } };
const PLANS = { claude: "Claude", codex: "Codex" };
// One file per Claude session, so no lock. Beside the state folder, not in it: Home's mods watch that one
// recursively, and every status-line update would reload them.
const READINGS = `${STATE}-limits`;
const MINUTE = 60_000;
const stopAt = (window) => config.stopAt?.[window] ?? 100;
const windowReading = (used, resets, at) => (Number.isFinite(used) && Number.isFinite(resets) && Number.isFinite(at)
  ? { used: Math.round(used), resets: resets * 1000, at } : undefined);

function record() {
  const { session_id: session, rate_limits: limits } = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(session) || !(limits?.five_hour || limits?.seven_day)) return;
  const only = (w) => (w ? { used_percentage: w.used_percentage, resets_at: w.resets_at } : null);
  const file = path.join(READINGS, `${session}.json`), tmp = `${file}.${process.pid}`;
  fs.mkdirSync(READINGS, { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), five_hour: only(limits.five_hour), seven_day: only(limits.seven_day) }));
  fs.renameSync(tmp, file);
  for (const old of fs.readdirSync(READINGS).map((f) => path.join(READINGS, f))) {
    if (Date.now() - fs.statSync(old).mtimeMs > 8 * 24 * 60 * MINUTE) fs.rmSync(old, { force: true });
  }
}

// The latest window wins. Within it, an idle session can write an old, lower figure again, so the
// highest of the last ten minutes counts.
function claudeReadings() {
  const files = fs.readdirSync(READINGS).filter((f) => f.endsWith(".json")).flatMap((f) => {
    try { return [JSON.parse(fs.readFileSync(path.join(READINGS, f), "utf8"))]; } catch { return []; }
  });
  return Object.fromEntries(Object.keys(WINDOWS).map((w) => {
    const all = files.flatMap((x) => windowReading(x?.[w]?.used_percentage, x?.[w]?.resets_at, x?.at) ?? []);
    const latest = Math.max(...all.map((r) => r.resets)), same = all.filter((r) => r.resets > latest - MINUTE);
    const newest = Math.max(...same.map((r) => r.at));
    return [w, same.filter((r) => r.at >= newest - 10 * MINUTE).sort((a, b) => b.used - a.used || b.at - a.at)[0]];
  }));
}

function* linesFromEnd(file) {
  const fd = fs.openSync(file, "r");
  try {
    let end = fs.fstatSync(fd).size, rest = Buffer.alloc(0);
    while (end > 0) {
      const size = Math.min(end, 256 << 10), chunk = Buffer.alloc(size);
      fs.readSync(fd, chunk, 0, size, end -= size);
      const data = Buffer.concat([chunk, rest]), cut = end ? data.indexOf(10) : -1;
      if (end && cut < 0) { rest = data; continue; }
      rest = data.subarray(0, Math.max(cut, 0)); // a line that starts further back
      yield* data.subarray(cut + 1).toString().split("\n").reverse();
    }
  } finally { fs.closeSync(fd); }
}
function lastCodexLimits(file) {
  for (const line of linesFromEnd(file)) {
    if (!line.includes('"token_count"')) continue;
    let x;
    try { x = JSON.parse(line); } catch { continue; }
    const limits = x.payload?.type === "token_count" ? x.payload.rate_limits : null, at = Date.parse(x.timestamp);
    if (limits?.limit_id === "codex" && limits.primary && Number.isFinite(at)) return { limits, at };
  }
  return null;
}
// Codex's session logs, last written first.
function codexLogs() {
  const root = path.join(process.env.CODEX_HOME || path.join(homedir(), ".codex"), "sessions");
  return fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".jsonl")).map((f) => path.join(root, f))
    .map((file) => ({ file, changed: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 })).sort((a, b) => b.changed - a.changed);
}
// The newest entry of any session log. A file last changed before the best one found can't hold a newer one.
function codexReadings() {
  let best = null;
  for (const { file, changed } of codexLogs()) {
    if (best && changed <= best.at) break;
    try {
      const found = lastCodexLimits(file);
      if (found && !(best?.at >= found.at)) best = found;
    } catch {}
  }
  return codexWindows(best);
}
function codexWindows(best) {
  if (!best) return {};
  // Which of primary and secondary is which window differs between plans.
  const given = [best.limits.primary, best.limits.secondary];
  return Object.fromEntries(Object.entries(WINDOWS).map(([w, { minutes }]) => {
    const x = given.find((g) => g?.window_minutes === minutes);
    return [w, windowReading(x?.used_percent, x?.resets_at, best.at)];
  }));
}
const safely = (read) => { try { return read(); } catch { return {}; } };
function readings() {
  return { claude: safely(claudeReadings), codex: safely(codexReadings) };
}

// A figure at or past the line holds until its window resets, however old. Below it, an old one says nothing.
function judge(reading, line) {
  if (!reading) return "unknown";
  if (reading.resets <= Date.now()) return "fresh";
  if (reading.used >= line) return "over";
  return Date.now() - reading.at > 30 * MINUTE ? "stale" : "room";
}
const clock = (ms) => {
  const date = new Date(ms), time = date.toTimeString().slice(0, 5);
  return date.toDateString() === new Date().toDateString() ? time : `${date.toDateString().slice(0, 10)} ${time}`;
};
const ago = (ms) => {
  const min = Math.max(0, Math.round((Date.now() - ms) / MINUTE));
  return min < 60 ? `${min}m ago` : min < 48 * 60 ? `${Math.floor(min / 60)}h ago` : `${Math.floor(min / 1440)}d ago`;
};
const planText = (windows) => Object.entries(WINDOWS).map(([w, { short }]) => {
  const r = windows[w];
  return `${short} ${{ unknown: () => "unknown", fresh: () => "fresh", room: () => `${r.used}%`,
    stale: () => `unknown (${r.used}%, ${ago(r.at)})`, over: () => `${r.used}% (${ago(r.at)}, resets ${clock(r.resets)})` }[judge(r, stopAt(w))]()}`;
}).join(", ");
const limitsText = () => {
  const all = readings(), lines = Object.entries(WINDOWS).map(([w, { short }]) => `${short} ${stopAt(w)}%`).join(", ");
  return `Limits (new work stops at ${lines}). ${Object.entries(PLANS).map(([cli, name]) => `${name}: ${planText(all[cli])}`).join(". ")}.`;
};

// Known to be below its lines.
function hasRoom(windows) {
  const states = Object.keys(WINDOWS).map((w) => judge(windows[w], stopAt(w)));
  return !states.includes("over") && !states.includes("stale") && !states.every((s) => s === "unknown");
}
// Where else the work could go. Only a plan known to have room is offered.
function elsewhere(cli, all, swap) {
  const other = cli === "codex" ? "claude" : "codex";
  if (!hasRoom(all[other])) {
    const full = Object.keys(WINDOWS).some((w) => judge(all[other][w], stopAt(w)) === "over");
    return `${full ? `${PLANS[other]} has no room either` : `What ${PLANS[other]} has left is unknown`} (${planText(all[other])}).`;
  }
  const roles = Object.entries(config.roles);
  if (cli === "codex") {
    const stand = roles.find(([, r]) => r.standsIn === "codex")?.[0];
    return stand && `For hard work: ${swap(stand)} (Claude: ${planText(all.claude)}).`;
  }
  return [`Codex has room (${planText(all.codex)}):`, ...roles.filter(([, r]) => r.cli === "codex").map(([name, r]) => `  ${swap(name)}   (${r.use})`)].join("\n");
}
// Refuses work on a plan that is at its line: the stop lines for a new start, 100% for what finishes one.
function needRoom(cli, { values, command, flags = [], cant, line = () => 100, swap }) {
  if (values.anyway) return;
  const all = readings(), over = Object.keys(WINDOWS).filter((w) => judge(all[cli]?.[w], line(w)) === "over");
  if (!over.length) return;
  const again = [SELF, ...command.map(quote), ...[...flags, "project"].flatMap((f) => (values[f] === undefined ? [] : [`--${f}`, quote(values[f])]))].join(" ");
  const free = Math.max(...over.map((w) => all[cli][w].resets));
  // wait --reset goes by the task's own runner, so it is no help for one named here.
  const wait = !values.role && !values.model && command[0] !== "sync" && free - Date.now() <= LONGEST_WAIT
    ? `Or wait: ${SELF} wait --reset${projectFlag(values)} (${clock(free)}).` : `Or wait until ${clock(free)}.`;
  refuse([...over.map((w) => {
    const r = all[cli][w];
    return `${PLANS[cli]} is at ${r.used}% of its ${WINDOWS[w].name} limit, read at ${clock(r.at)} (${ago(r.at)}). It resets ${clock(r.resets)}.`;
  }), `So ${cant}.`, swap && elsewhere(cli, all, (role) => swap(role, again)), wait,
  `To go ahead anyway: ${again} --anyway`].filter(Boolean).join("\n"));
}
const RUNNER = ["role", "model", "effort"];
const projectFlag = (values) => (values.project === undefined ? "" : ` --project ${quote(values.project)}`);
// Rework runs on the worker that stays, or on the one the task would get now.
function roomToRework(task, staying, values, command) {
  const cli = staying ? config.roles[task.role]?.cli : setRunner({ role: task.role, model: task.model, effort: task.effort }, values).cli;
  needRoom(cli, { values, command, flags: RUNNER, cant: `${task.id} can't be reworked there`,
    swap: (role, again) => (staying ? `${SELF} edit ${task.id} --role ${role}${projectFlag(values)}, then ${again}`
      : `${SELF} ${command.map(quote).join(" ")} --role ${role}${projectFlag(values)}`) });
}

// ---- cut off: an agent a usage limit stopped, as its own session log tells it

const FULL = 95; // a cut-off log can end a few points short of 100
const GRACE = 5 * MINUTE; // how long after a reset Claude Code is given to continue by itself
const LONGEST_WAIT = 6 * 60 * MINUTE;

// A log's rows, last first. A line still being written, or broken, throws: the log is unclear.
function* rowsFromEnd(lines) {
  let last = true;
  for (const line of lines) {
    if (last && line) throw new Error("unfinished line");
    last = false;
    if (line) yield JSON.parse(line);
  }
}
// Both take a log's lines, last first, and give the cut-off it ends in, or null.
export function claudeCut(lines) {
  let cut = null;
  for (const x of rowsFromEnd(lines)) {
    if (x.isSidechain) continue;
    if (x.type === "system" && typeof x.content === "string" && x.content.startsWith("Usage limit reached")) cut ??= { at: Date.parse(x.timestamp) };
    else if (!cut && x.type === "queue-operation" && x.operation === "enqueue") return null; // it is about to go on
    else if (x.type === "assistant" && x.error === "rate_limit" && x.quotaLimits?.status === "rejected") {
      const { rateLimitType: window, resetsAt } = x.quotaLimits;
      return { at: Date.parse(x.timestamp), window, resets: Number.isFinite(resetsAt) ? resetsAt * 1000 : undefined };
    } else if (x.type === "user" || x.type === "assistant") return cut;
  }
  return cut;
}
export function codexCut(lines) {
  for (const x of rowsFromEnd(lines)) {
    const event = x.type === "event_msg" ? x.payload : null;
    if (event?.type !== "task_started" && event?.type !== "task_complete") continue;
    return event.error?.codex_error_info === "usage_limit_exceeded" ? { at: Date.parse(x.timestamp) } : null;
  }
  return null;
}
function firstRow(file) {
  const fd = fs.openSync(file, "r");
  try {
    const head = Buffer.alloc(256 << 10), size = fs.readSync(fd, head, 0, head.length, 0), end = head.subarray(0, size).indexOf(10);
    return end < 0 ? null : JSON.parse(head.toString("utf8", 0, end));
  } finally { fs.closeSync(fd); }
}
// The log of the Codex started in dir since then. Codex's own subagents have an object as their source.
function codexLog(dir, since) {
  return codexLogs().filter((x) => x.changed >= since).find(({ file }) => {
    let meta;
    try { meta = firstRow(file); } catch { return false; }
    return meta?.type === "session_meta" && meta.payload.cwd === dir && typeof meta.payload.source === "string" && Date.parse(meta.payload.timestamp) >= since;
  })?.file;
}
// The cut-off that stopped the agent in this slot, or null. Nothing is one without its record and a clear
// log, or while hc says it works.
function cutOff(project, task, slot, live = liveTerminals()) {
  const on = task.sessions?.[slot];
  if (!on || (task[slot] && task[slot] !== on.terminal) || wordOf(live.get(task[slot])) === "working") return null;
  try {
    const dir = fs.realpathSync(worktree(project, task.id));
    const file = on.cli === "claude" ? path.join(sessionDir(dir), `${on.id}.jsonl`) : codexLog(dir, on.at);
    const cut = file && (on.cli === "claude" ? claudeCut : codexCut)(linesFromEnd(file));
    if (!cut || cut.at <= on.told) return null; // told to continue since
    if (!cut.resets) {
      // The log doesn't say: take the full window that was running then, the later one of two.
      // Failing to find it leaves the reset unknown; the cut-off stands.
      const windows = safely(() => (on.cli === "claude" ? claudeReadings() : codexWindows(lastCodexLimits(file))));
      const full = Object.entries(windows).filter(([w, r]) => r?.used >= FULL && r.resets > cut.at && r.resets - WINDOWS[w].minutes * MINUTE <= cut.at)
        .sort(([, a], [, b]) => b.resets - a.resets)[0];
      if (full) [cut.window, cut.resets] = [full[0], full[1].resets];
    }
    // Claude Code continues by itself, unless the reset is more than a day away.
    const auto = on.cli === "claude" && cut.resets - cut.at <= 24 * 60 * MINUTE && Date.now() < cut.resets + GRACE;
    return { ...cut, cli: on.cli, auto };
  } catch { return null; }
}
// A role on the other plan for the same work, offered only when that plan is known to have room.
function otherRole(task, cli) {
  const other = cli === "codex" ? "claude" : "codex";
  if (!hasRoom(readings()[other])) return null;
  const roles = Object.entries(config.roles).filter(([, r]) => r.cli === other && r.prompt === config.roles[task.role]?.prompt);
  return (cli === "codex" ? roles.find(([, r]) => r.standsIn === "codex") : roles.at(-1))?.[0];
}
function cutText(project, task, cut) {
  const review = task.status === "review", past = cut.resets <= Date.now(), window = WINDOWS[cut.window];
  const what = `cut off by ${window ? `the ${PLANS[cut.cli]} ${window.name} limit` : `a ${PLANS[cut.cli]} usage limit`}`;
  if (!review && fs.existsSync(path.join(worktree(project, task.id), REPORT))) return `${what}; its report is there: ${SELF} submit ${task.id}`;
  const when = !cut.resets ? "reset time unknown" : cut.auto ? `continues by itself after ${clock(cut.resets)}` : `${past ? "reset" : "resets"} ${clock(cut.resets)}`;
  const then = cut.auto ? "" : `. ${past ? "Now" : "Then"}: ${review ? `${SELF} stop ${task.id}, then ${SELF} review ${task.id}` : `${SELF} start ${task.id}`}`;
  const role = !review && !past && otherRole(task, cut.cli);
  return `${what}, ${when}${then}${role ? `. Or now: ${SELF} start ${task.id} --role ${role}` : ""}`;
}
// The same agent goes on in its own terminal: its conversation is kept and no launch is used.
function resume(project, id, cut, values) {
  if (cut.resets > Date.now() && !values.anyway) refuse(`${id} is cut off until ${clock(cut.resets)}. Wait: ${SELF} wait --reset. Or move it now with --role. If the limit has reset early: --anyway`);
  const state = load(project), task = taskOf(state, id), live = liveTerminals();
  expectSlot(state, live, id);
  if (!cutOff(project, task, "terminal", live)) refuse(`${id}'s worker is going again by itself.`);
  const sent = exec("hc", ["send", task.terminal, "The limit has reset. Continue."]);
  if (sent.code !== 0) refuse(`${sent.err || sent.out}\nLook: hc read ${task.terminal} --lines 60. To start a new worker on its files: ${SELF} stop ${id}, then ${SELF} start ${id}`);
  mutate(project, (s) => {
    const t = taskOf(s, id);
    t.sessions.terminal.told = t.since = Date.now();
  });
  say(`Told ${id}'s worker to continue in ${task.terminal}.`);
}

// ---- commands

const commands = {};

commands.limits = ({ positionals: [what] }) => {
  // Runs inside every Claude session: it says nothing and never fails.
  if (what === "record") { try { record(); } catch {} return; }
  if (what) refuse(`Usage: ${SELF} limits`);
  say(limitsText());
};

commands.new = ({ values, positionals: [name] }) => {
  if (!NAME.test(name ?? "")) refuse("Name: 1-16 of a-z 0-9 -, starting with a letter.");
  const brief = values.brief ?? refuse("Pass --brief \"what to build\"."), title = cleanTitle(values.title ?? "Manager");
  const repo = path.join(PROJECTS, name);
  if (fs.existsSync(repo)) refuse(`${repo} already exists. To put it under a manager: ${SELF} adopt ${name} --brief "..."`);
  const sector = sectorOf(values.sector);
  expectFree(name);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "BRIEF.md"), `# ${name}\n\n${brief}\n`);
  git(repo, "add", "BRIEF.md");
  git(repo, "commit", "-q", "-m", "docs: add project brief");
  register(name, repo, "main", brief, title, { sector });
  say(`Created ${repo}`);
  if (!values["no-open"]) commands.open({ values, positionals: [name] });
};

// The part of the person's life a factory belongs to (config.json: sectors). The sidebar groups them by it.
// Limits may rest on it, so an agent can't choose one.
function sectorOf(id) {
  if (id !== undefined && isWorking()) refuse("Only the person and Jiyu choose a sector.");
  const known = Object.keys(config.sectors);
  return known.includes(id ?? known[0]) ? id ?? known[0] : refuse(`No sector "${id}". There is: ${known.join(", ")}.`);
}
commands.sector = ({ values, positionals: [id] }) => {
  if (!id) refuse(`Usage: ${SELF} sector <${Object.keys(config.sectors).join("|")}> --project p`);
  const project = currentProject(values.project), sector = sectorOf(id);
  mutate(project, (s) => { s.sector = sector; });
  say(`${project} is under ${config.sectors[sector]}.`);
};

// Puts an existing repo under a manager. Its files, branches and commits aren't touched.
commands.adopt = ({ values, positionals: [name] }) => {
  if (!NAME.test(name ?? "")) refuse(`Usage: ${SELF} adopt <existing repo in ${PROJECTS}> --brief "..."`);
  const brief = values["brief-file"] ? fs.readFileSync(values["brief-file"], "utf8") : values.brief ?? refuse("Pass --brief or --brief-file: where the project stands and what is wanted.");
  if (!brief.trim()) refuse("The brief is empty.");
  const title = cleanTitle(values.title ?? "Manager");
  const sector = sectorOf(values.sector);
  expectFree(name);
  const { repo, main } = existingRepo(values.path ? expand(values.path) : path.join(PROJECTS, name));
  register(name, repo, main, brief, title, { sector, adopted: true });
  say(`Adopted ${repo} on ${main}.${git(repo, "status", "--porcelain") ? " It has uncommitted changes: commit them before the first merge." : ""}`);
  if (!values["no-open"]) commands.open({ values, positionals: [name] });
};

const NAME = /^[a-z][a-z0-9-]{0,15}$/;
function existingRepo(dir) {
  if (!fs.existsSync(path.join(dir, ".git", "objects"))) refuse(`${dir} isn't a git repository.`);
  const repo = fs.realpathSync(dir), taken = projects().find((p) => { const s = load(p); return [s, ...(s.repos ?? [])].some((r) => r.repo === repo); });
  if (taken) refuse(`${repo} already belongs to ${taken}.`);
  const main = git(repo, "branch", "--show-current") || refuse(`${repo} isn't on a branch.`);
  if (exec("git", ["-C", repo, "rev-parse", "-q", "--verify", "HEAD"]).code !== 0) refuse(`${repo} has no commits.`);
  return { repo, main };
}
function exclude(repo) {
  fs.mkdirSync(path.join(repo, ".git", "info"), { recursive: true });
  fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), `\n${REPORT}\n`);
}
function expectFree(name) {
  if (fs.existsSync(stateFile(name)) || fs.existsSync(path.join(WORKSPACES, name))) refuse(`"${name}" is taken.`);
}
function register(name, repo, main, brief, title, extra = {}) {
  exclude(repo);
  fs.mkdirSync(path.join(WORKSPACES, name), { recursive: true });
  fs.mkdirSync(stateDir(name), { recursive: true });
  save({ project: name, repo: fs.realpathSync(repo), main, ...extra, brief, status: "active", managers: [], logo: null, check: null, question: null, summary: null,
    maxWorkers: config.maxWorkers, maxRuns: config.maxRuns, runs: 0, tasks: [], created: Date.now(), updated: Date.now(),
    manager: { title, terminal: null, space: null, session: randomUUID(), started: false } });
}

// A Herdr space: the lead manager's terminal with the board beside it, and a tab for each other manager.
commands.open = ({ values, positionals: [name] }) => {
  const project = currentProject(name), state = load(project), live = liveTerminals();
  if (live.has(state.manager.terminal)) {
    const wanted = managerRef(state, values.manager);
    if (live.has(wanted.terminal)) {
      if (!values.background) must("herdr-app", ["do", "pane.focus", "--terminal", wanted.terminal]);
      say(`${project}'s ${titleOf(wanted)} is already running in ${wanted.terminal}.`);
    }
  } else {
    const made = JSON.parse(must("herdr-app", ["do", "space.new", JSON.stringify({ name: project, folder: state.repo, tab: titleOf(state.manager),
      argv: managerArgv(project, LEAD), focus: !values.background })]));
    if (!made.terminal) refuse(`Herdr didn't start the manager: ${JSON.stringify(made)}`);
    mutate(project, (s) => { s.manager.terminal = made.terminal; s.manager.space = made.space; });
    const outcome = settle(made.terminal, state.repo);
    furnish(made, state.manager.space, "factory-board", { project });
    say(`Manager ${outcome} in ${made.terminal}.`);
  }
  for (const { id, terminal } of state.managers ?? []) if (!live.has(terminal)) openHired(project, id);
};
// Puts a mod beside an agent's new terminal, and closes the space its last one left with only that mod in it.
function furnish(made, oldSpace, mod, props = {}) {
  const { spaces } = JSON.parse(must("herdr-app", ["ls"]));
  const old = spaces.find((s) => s.id === oldSpace && s.id !== made.space);
  if (old && !old.tabs.some((t) => t.terminals.length)) must("herdr-app", ["do", "space.close", "--id", old.id, "--confirmed", "true"]);
  const pane = spaces.find((s) => s.id === made.space)?.tabs.flatMap((t) => t.terminals).find((t) => t.terminal === made.terminal)?.pane;
  if (!pane) return null;
  return { pane, beside: JSON.parse(must("herdr-app", ["do", "pane.split", JSON.stringify({ direction: "right", pane, mod, props })])).pane };
}
const managerArgv = (project, id) => [path.join(homedir(), ".local/bin/factory"), "manager", project, ...(id === LEAD ? [] : [id])];

function openHired(project, id) {
  const state = load(project), manager = managerRef(state, id);
  if (!liveTerminals().has(state.manager.terminal)) refuse(`${project}'s lead manager isn't running. Run: ${SELF} open ${project}`);
  const made = JSON.parse(must("herdr-app", ["do", "tab.new", JSON.stringify({ name: titleOf(manager), space: tabOf(state.manager.terminal)?.space ?? state.manager.space, folder: state.repo,
    argv: managerArgv(project, id), focus: false })]));
  if (!made.terminal) refuse(`Herdr didn't start ${titleOf(manager)}: ${JSON.stringify(made)}`);
  mutate(project, (s) => { managerRef(s, id).terminal = made.terminal; });
  say(`${titleOf(manager)} ${settle(made.terminal, state.repo)} in ${made.terminal}.`);
}
function tabOf(terminal) {
  for (const space of JSON.parse(must("herdr-app", ["ls"])).spaces) {
    const tab = space.tabs.find((t) => t.terminals.some((x) => x.terminal === terminal));
    if (tab) return { tab: tab.id, space: space.id };
  }
  return null;
}

// Another manager for one area of the project, with its own session, tasks and questions.
commands.hire = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project);
  if (!/^[a-z][a-z0-9-]{0,11}$/.test(id ?? "") || id === LEAD) refuse("Manager id: 1-12 of a-z 0-9 -, starting with a letter.");
  const title = cleanTitle(values.title ?? refuse('Pass --title "<job title>" and --duty "<what it is responsible for>".'));
  const duty = values.duty?.trim() || refuse('Pass --duty "<what it is responsible for>".');
  mutate(project, (s) => {
    if (s.managers?.some((m) => m.id === id)) refuse(`${project} already has a manager "${id}".`);
    (s.managers ??= []).push({ id, title, duty, terminal: null, session: randomUUID(), started: false });
  });
  say(`Hired ${title} (${id}).`);
  if (!values["no-open"]) openHired(project, id);
};

// Ends a hired manager. Its tasks go to the lead.
commands.retire = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project), state = load(project);
  if (!id || id === LEAD) refuse("Which hired manager? The lead stays.");
  const manager = managerRef(state, id), live = liveTerminals();
  const busy = state.tasks.filter((t) => ownerOf(t) === id && (t.launching || live.has(agentOf(t)))).map((t) => t.id);
  if (busy.length) refuse(`Its agents are on ${busy.join(", ")}. Stop them first: ${SELF} stop ${busy.join(" ")}`);
  const { moved, resting } = mutate(project, (s) => {
    const mine = s.tasks.filter((t) => ownerOf(t) === id), resting = mine.flatMap((t) => [t.terminal, t.reviewer]);
    for (const t of mine) { delete t.manager; t.terminal = null; t.reviewer = null; }
    s.managers = s.managers.filter((m) => m.id !== id);
    return { moved: mine.filter((t) => t.status !== "done" && !t.archived).map((t) => t.id), resting };
  });
  resting.forEach(kill);
  kill(manager.terminal);
  say(`Retired ${titleOf(manager)}.${moved.length ? ` The lead now has ${moved.join(", ")}.` : ""}`);
};

// A manager's job title, shown as its name in Herdr.
commands.title = ({ values, positionals: words }) => {
  const project = currentProject(values.project), title = cleanTitle(words.join(" "));
  const manager = mutate(project, (s) => Object.assign(managerRef(s, chosenManager(s, values)), { title }));
  if (liveTerminals().has(manager.terminal)) {
    const at = tabOf(manager.terminal);
    if (at) must("herdr-app", ["do", "tab.rename", JSON.stringify({ id: at.tab, name: title })]);
  }
  say(`Now called ${title}.`);
};

// The project's picture in Herdr. Copied, because the app only shows images from its own folder.
commands.logo = ({ values, positionals: [file] }) => {
  const project = currentProject(values.project), old = load(project).logo;
  if (!file && !values.none) return say(old ?? "none set");
  let logo = null;
  if (!values.none) {
    const ext = path.extname(file).toLowerCase();
    if (![".svg", ".png", ".jpg", ".jpeg", ".webp"].includes(ext)) refuse("A logo is an svg, png, jpg or webp file.");
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) refuse(`No file ${file}.`);
    const data = fs.readFileSync(file);
    if (!data.length || data.length > 2_000_000) refuse("A logo is at most 2 MB.");
    // A new name for new content, so the app doesn't keep showing the old picture.
    logo = path.join("data/factory-logos", `${project}-${createHash("sha256").update(data).digest("hex").slice(0, 8)}${ext}`);
    fs.mkdirSync(path.join(APP, "data/factory-logos"), { recursive: true });
    fs.writeFileSync(path.join(APP, logo), data);
  }
  mutate(project, (s) => { s.logo = logo; });
  if (old && old !== logo) fs.rmSync(path.join(APP, old), { force: true });
  say(logo ? `Logo set from ${file}.` : "Logo removed.");
};

// ---- move: a project's commits, worktrees, tasks and manager session go into another repo

const sessionDir = (repo) => path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude"), "projects", repo.replace(/[^a-zA-Z0-9]/g, "-"));
const ownTerminals = (state) => [...managersOf(state).map((m) => m.terminal), ...state.tasks.flatMap((t) => [t.terminal, t.reviewer])].filter(Boolean);

// The tree `to` gets: its own changes since `base` plus the project's. Objects are only added, never replaced.
function mergedTree(from, to, main, base) {
  for (const entry of fs.readdirSync(path.join(from, ".git/objects"))) {
    if (entry !== "info") fs.cpSync(path.join(from, ".git/objects", entry), path.join(to, ".git/objects", entry), { recursive: true, force: false });
  }
  const theirs = git(from, "rev-parse", main), ours = git(to, "rev-parse", "HEAD");
  const related = exec("git", ["-C", to, "merge-base", ours, theirs]);
  const start = base ? exec("git", ["-C", to, "rev-parse", "-q", "--verify", `${base}^{commit}`]).out : related.out;
  if (!start) refuse(base ? `${to} has no commit ${base}.` : `${from} and ${to} share no history. Pass --base <commit>: the commit of ${to} that ${from} was copied from.`);
  if (exec("git", ["-C", to, "merge-base", "--is-ancestor", start, ours]).code !== 0) refuse(`${start} isn't in ${to}'s current branch.`);
  const r = exec("git", ["-C", to, "merge-tree", "--write-tree", "--name-only", "--no-messages", `--merge-base=${start}`, ours, theirs]);
  if (r.code !== 0) refuse(`Both repos changed the same lines since ${start.slice(0, 7)}; nothing was moved:\n${r.err || r.out.split("\n").slice(1).join("\n")}`);
  return { tree: r.out, ours, theirs };
}

commands.move = ({ values, positionals: [from, to] }) => {
  const name = /^[a-z][a-z0-9-]{0,15}$/;
  if (!name.test(from ?? "") || !name.test(to ?? "") || from === to) refuse(`Usage: ${SELF} move <project> <existing repo in ${PROJECTS}>`);
  const state = load(from), source = state.repo, target = path.join(PROJECTS, to);
  if (!fs.existsSync(path.join(target, ".git", "objects"))) refuse(`${target} isn't a git repository.`);
  const repo = fs.realpathSync(target), oldTrees = path.join(WORKSPACES, from), newTrees = path.join(WORKSPACES, to);
  if (fs.existsSync(stateDir(to)) || fs.existsSync(newTrees)) refuse(`"${to}" is already a factory project or has worktrees in ${newTrees}.`);
  if (ownTerminals(state).includes(process.env.HC_TERMINAL_ID)) refuse("A move stops the project's agents, this one included. Run it from another terminal.");
  if (state.repos?.length) refuse("Projects with attached repositories can't be moved yet.");
  if (state.tasks.some((t) => t.launching)) refuse("An agent is starting. Try again in a minute.");
  const main = git(repo, "branch", "--show-current") || refuse(`${repo} isn't on a branch.`);
  for (const [dir, branch] of [[source, state.main], [repo, main]]) {
    if (git(dir, "branch", "--show-current") !== branch) refuse(`${dir} isn't on ${branch}.`);
    if (git(dir, "status", "--porcelain")) refuse(`${dir} has uncommitted changes.`);
  }
  const branches = () => git(source, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/factory/").split("\n").filter(Boolean).map((l) => l.split(" "));
  for (const [ref, sha] of branches()) {
    const there = exec("git", ["-C", repo, "rev-parse", "-q", "--verify", ref]).out;
    if (there && there !== sha) refuse(`${repo} already has a different ${ref.slice(11)}.`);
  }
  // Worktree folders keep their uncommitted files; only git's records of them are rewritten.
  const trees = (fs.existsSync(oldTrees) ? fs.readdirSync(oldTrees) : []).filter((id) => fs.existsSync(path.join(oldTrees, id, ".git"))).map((id) => {
    const record = path.basename(fs.readFileSync(path.join(oldTrees, id, ".git"), "utf8").trim());
    if (fs.existsSync(path.join(repo, ".git/worktrees", record))) refuse(`${repo} already has a worktree named ${record}.`);
    return { id, record };
  });
  mergedTree(source, repo, state.main, values.base); // refuses before anything stops

  managersOf(state).forEach((m) => kill(m.terminal));
  commands.stop({ values: { project: from, all: true }, positionals: [] });

  withLock(from, () => {
    const now = load(from);
    const { tree, ours, theirs } = mergedTree(source, repo, now.main, values.base);
    const commit = git(repo, "commit-tree", tree, "-p", ours, "-p", theirs, "-m", `chore: move ${from} into ${to}`);
    git(repo, "merge", "-q", "--ff-only", "--no-overwrite-ignore", commit);
    // Files only the old .gitignore covered would make the repo look dirty and block merges.
    const loose = git(repo, "-c", "core.quotePath=false", "ls-files", "--others", "--exclude-standard", "--directory").split("\n").filter(Boolean);
    fs.mkdirSync(path.join(repo, ".git/info"), { recursive: true });
    fs.appendFileSync(path.join(repo, ".git/info/exclude"), `\n${[REPORT, ...loose.map((f) => `/${f}`)].join("\n")}\n`);
    for (const [ref, sha] of branches()) git(repo, "update-ref", ref, sha);

    if (fs.existsSync(oldTrees)) fs.renameSync(oldTrees, newTrees); else fs.mkdirSync(newTrees, { recursive: true });
    for (const { id, record } of trees) {
      const admin = path.join(repo, ".git/worktrees", record), link = path.join(newTrees, id, ".git");
      fs.cpSync(path.join(source, ".git/worktrees", record), admin, { recursive: true, filter: (f) => !path.basename(f).startsWith("fsmonitor--daemon") });
      fs.writeFileSync(path.join(admin, "gitdir"), `${link}\n`);
      fs.writeFileSync(link, `gitdir: ${admin}\n`);
    }
    git(source, "worktree", "prune");

    const oldSession = sessionDir(source), newSession = sessionDir(repo);
    const resumable = (session) => fs.existsSync(path.join(oldSession, `${session}.jsonl`));
    for (const { session } of managersOf(now)) if (resumable(session)) for (const file of [`${session}.jsonl`, session]) {
      if (fs.existsSync(path.join(oldSession, file))) fs.cpSync(path.join(oldSession, file), path.join(newSession, file), { recursive: true });
    }

    fs.cpSync(stateDir(from), stateDir(to), { recursive: true, filter: (f) => !["lock", "merge.lock", "state.json"].includes(path.basename(f)) });
    const moved = (m) => ({ ...m, terminal: null, started: m.started && resumable(m.session),
      notice: `The person moved this project from "${from}" to "${to}". The repository is now ${repo} (branch \`${main}\`), which was ${to}'s own repo and now has the history of both. Worktrees are in ${newTrees}, with their uncommitted files. ${source} is an old copy: don't use it. All agents were stopped, so start the stopped tasks again. Earlier messages, task specs and docs may still name the old paths.` });
    save({ ...now, project: to, repo, main, updated: Date.now(), manager: moved(now.manager), managers: (now.managers ?? []).map(moved) });
    fs.rmSync(stateDir(from), { recursive: true });
  });
  say(`Moved ${from} into ${repo}. ${source} is untouched; delete it when you no longer want it.`);
  if (!values["no-open"]) commands.open({ values, positionals: [to] });
};

// What the manager's terminal runs. Resumes the same Claude session after the first start.
commands.manager = ({ positionals: [project, id = LEAD] }) => {
  const state = load(project), manager = managerRef(state, id), role = config.roles.manager;
  const terminal = process.env.HC_TERMINAL_ID ?? refuse("Run this from a Herdr terminal.");
  mutate(project, (s) => { const m = managerRef(s, id); m.terminal = terminal; m.started = true; delete m.notice; });
  const notice = manager.notice ? `${manager.notice}\n\n` : "";
  const start = manager.started
    ? ["--resume", manager.session, `${notice}Your terminal restarted. Run \`${SELF} status\` and continue.`]
    : ["--session-id", manager.session, `${notice}${id !== LEAD ? `You are now this project's ${titleOf(manager)}. Your responsibility: ${manager.duty}\n\nRun \`${SELF} status\` to see what the others have, then start on yours. The project's brief, for context:`
      : state.adopted ? "Take over this existing project." : "Build this project."}\n\n${state.brief}`];
  const system = fill("manager", { project, repo: state.repo, main: state.main, workspaces: path.join(WORKSPACES, project), title: titleOf(manager),
    position: id === LEAD ? "You are the lead manager: everything no other manager is responsible for is yours. `factory status` lists the others, if any."
      : `You are one of several managers. You are responsible only for: ${manager.duty}\nThe lead manager has the rest. Where these instructions say the project, read your responsibility. Finishing (\`factory finish\`) reports your part to the lead and leaves the project open.`,
    roles: Object.entries(config.roles).filter(([k]) => !["manager", "reviewer"].includes(k)).map(([k, r]) => `- \`${k}\` (${r.model}): ${r.use}`).join("\n") });
  const r = spawnSync("claude", ["--model", role.model, "--effort", role.effort, "--permission-mode", "auto",
    "--settings", claudeSettings(project), "--append-system-prompt", system, ...start],
  { stdio: "inherit", cwd: state.repo, env: { ...process.env, FACTORY_PROJECT: project } });
  process.exitCode = r.status ?? 1;
};

// ---- Jiyu: the person's own agent, over every factory. Managers' questions reach it first.

// A folder of its own: starting in the home folder would mean trusting all of it, every time.
const JIYU_DIR = path.join(WORKSPACES, "jiyu");
const jiyuFile = () => path.join(STATE, "jiyu.json");
const loadJiyu = () => { try { return JSON.parse(fs.readFileSync(jiyuFile(), "utf8")); } catch (e) { if (e.code === "ENOENT") return null; throw e; } };
function saveJiyu(jiyu) {
  fs.mkdirSync(STATE, { recursive: true });
  const tmp = `${jiyuFile()}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(jiyu, null, 2));
  fs.renameSync(tmp, jiyuFile());
}
const isJiyu = () => Boolean(process.env.HC_TERMINAL_ID) && loadJiyu()?.terminal === process.env.HC_TERMINAL_ID;
// Runs in the terminal of a factory's manager, worker or reviewer.
const isWorking = () => {
  const me = process.env.HC_TERMINAL_ID;
  return Boolean(me) && projects().some((p) => { const s = load(p); return caller(s) || s.tasks.some((t) => [t.terminal, t.reviewer].includes(me)); });
};
const jiyuTerminal = () => { const t = loadJiyu()?.terminal; return t && liveTerminals().has(t) ? t : null; };

commands.jiyu = ({ values, positionals: [word] }) => {
  if (word === "run") return runJiyu();
  if (word === "deliver") return deliver(values.now);
  const jiyu = loadJiyu() ?? { terminal: null, space: null, session: randomUUID() };
  if (jiyu.terminal && liveTerminals().has(jiyu.terminal)) {
    if (!values.background) must("herdr-app", ["do", "pane.focus", "--terminal", jiyu.terminal]);
    return say(`Jiyu is already running in ${jiyu.terminal}.`);
  }
  saveJiyu(jiyu);
  fs.mkdirSync(JIYU_DIR, { recursive: true });
  const made = JSON.parse(must("herdr-app", ["do", "space.new", JSON.stringify({ name: "Jiyu", tab: "Jiyu", folder: JIYU_DIR,
    argv: [path.join(homedir(), ".local/bin/factory"), "jiyu", "run"], focus: !values.background })]));
  if (!made.terminal) refuse(`Herdr didn't start Jiyu: ${JSON.stringify(made)}`);
  saveJiyu({ ...loadJiyu(), terminal: made.terminal, space: made.space });
  const outcome = settle(made.terminal, fs.realpathSync(JIYU_DIR));
  const panes = furnish(made, jiyu.space, "factory-home");
  if (panes) must("herdr-app", ["do", "pane.rename", JSON.stringify({ pane: panes.beside, name: "Home" })]);
  if (!values.background) must("herdr-app", ["do", "pane.focus", "--terminal", made.terminal]);
  // The conversation gets the wider half. Herdr only resizes panes on screen, so this may fail.
  if (panes) exec("herdr-app", ["do", "pane.resize", JSON.stringify({ direction: "right", pane: panes.pane, px: 150 })]);
  say(`Jiyu ${outcome} in ${made.terminal}.`);
};
function runJiyu() {
  const jiyu = loadJiyu() ?? refuse(`Run: ${SELF} jiyu`), role = config.jiyu;
  const terminal = process.env.HC_TERMINAL_ID ?? refuse("Run this from a Herdr terminal.");
  saveJiyu({ ...jiyu, terminal });
  if (hasMail()) deliverLater();
  const start = fs.existsSync(path.join(sessionDir(fs.realpathSync(JIYU_DIR)), `${jiyu.session}.jsonl`)) ? ["--resume", jiyu.session, `Your terminal restarted. Run \`${SELF} overview\` and tell the person what needs them, if anything.`]
    : ["--session-id", jiyu.session, `You are starting for the first time. Run \`${SELF} overview\`, then greet the person with where each factory stands and what needs them. Change nothing.`];
  const settings = JSON.parse(claudeSettings("jiyu", { additionalDirectories: [WORKSPACES, STATE] }));
  const r = spawnSync("claude", ["--model", role.model, "--effort", role.effort, "--permission-mode", "auto",
    "--settings", JSON.stringify(settings), "--append-system-prompt", fill("jiyu", { factory: HERE }), ...start], { stdio: "inherit", cwd: JIYU_DIR });
  process.exitCode = r.status ?? 1;
}

// ---- Home: the dashboard beside Jiyu. Its facts come from the factories; Jiyu's words and the layout are kept here.

const SECTIONS = { briefing: "Briefing", inbox: "Needs you", issues: "Issues", reports: "From the factories", performance: "Performance" };
const homeFile = () => path.join(STATE, "home.json");
function loadHome() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(homeFile(), "utf8")); } catch (e) { if (e.code !== "ENOENT") throw e; }
  return { briefing: null, issues: [], news: [], lessons: [], sections: Object.keys(SECTIONS), titles: {}, seen: null, picture: null, ...saved };
}
const changeHome = (fn) => withLock("", () => {
  const state = loadHome(), result = fn(state), tmp = `${homeFile()}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, homeFile());
  return result;
}, "home.lock");
// News for Jiyu waits in the state until Jiyu's turn ends, so it never lands in the middle of a
// conversation. A process of its own does the waiting: the sender goes on at once.
function tellJiyu(text, now = false) {
  changeHome((home) => { home.news.push(text); });
  deliverLater(now);
}
const deliverLater = (now = false) => spawn(process.execPath, [fileURLToPath(import.meta.url), "jiyu", "deliver", ...(now ? ["--now"] : [])],
  { detached: true, stdio: "ignore" }).unref();
// Types the waiting news into Jiyu. Put back when Herdr doesn't take it: Jiyu is still starting, or blocked.
const NEWS = "From Home:"; // starts what this program types itself, so `heard` can tell it from the person
// Issues the person wrote in wait in Jiyu's inbox (`inbox`: since when, and from which message). Jiyu hears once
// that they wait (`rung`), and picks the moment: `factory home take`.
// One the person is done with stays there after that (`taken`), until Jiyu has summed it up.
// It rings no more unless something new comes in; `overview` lists it, which Jiyu runs at every start.
const toJiyu = (issue, from = issue.thread.length) => { if (!issue.inbox || issue.inbox.taken) issue.inbox = { at: Date.now(), from }; issue.inbox.rung = false; };
const waiting = (home) => home.issues.filter((x) => x.inbox && x.status !== "archived").sort((a, b) => Boolean(b.urgent) - Boolean(a.urgent) || a.inbox.at - b.inbox.at);
const hasMail = () => { const home = loadHome(); return home.news.length > 0 || waiting(home).some((x) => !x.inbox.rung); };
function sendNews(terminal) {
  const { news, rung } = changeHome((home) => {
    const list = waiting(home), rung = list.filter((x) => !x.inbox.rung).map((x) => x.id), news = home.news.splice(0);
    for (const x of list) x.inbox.rung = true;
    return { news, rung };
  }), list = rung.length ? waiting(loadHome()) : [];
  const parts = [...news];
  if (list.length) parts.push(`Waiting for you on Home:\n${list.map((x) => `- Issue ${x.id}${x.urgent ? ", urgent" : ""}: ${nameOf(x)}`).join("\n")}\nPick one when it fits, urgent first: ${SELF} home take <n>`);
  if (!parts.length || exec("hc", ["send", terminal, `${NEWS}\n${parts.join("\n\n")}`]).code === 0) return true;
  changeHome((home) => {
    home.news.unshift(...news);
    for (const x of home.issues) if (x.inbox && rung.includes(x.id)) x.inbox.rung = false;
  });
  return false;
}
function deliver(now) {
  const lock = path.join(STATE, "deliver.lock"), up = jiyuTerminal();
  if (now && up && sendNews(up)) return; // else it waits like the rest
  let pid = 0;
  try { pid = Number(fs.readFileSync(lock, "utf8")); } catch {}
  // One waits already, for all news. By name: after a crash the number may belong to another program.
  if (pid && exec("ps", ["-ww", "-o", "command=", "-p", String(pid)]).out.includes("jiyu deliver")) return;
  fs.writeFileSync(lock, String(process.pid));
  try {
    while (hasMail()) {
      const terminal = jiyuTerminal();
      if (!terminal) return; // told when Jiyu starts
      if (RESTING.has(wordOf(liveTerminals().get(terminal))) && sendNews(terminal)) continue;
      sleep(2000);
      exec("hc", ["wait", "--timeout", "540", terminal]);
    }
  } finally { fs.rmSync(lock, { force: true }); }
  if (hasMail()) deliverLater(); // came in while this one was leaving
}
const short = (text, max, what) => {
  const line = (text ?? "").trim();
  return line && line.length <= max ? line : refuse(`${what} is 1 to ${max} characters.`);
};
function dueDate(text) {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d))?$/.exec(text) ?? refuse("Write the date as 2027-01-31 or \"2027-01-31 09:00\".");
  const [y, mo, d, h, min] = [m[1], m[2], m[3], m[4] ?? 0, m[5] ?? 0].map(Number), date = new Date(y, mo - 1, d, h, min);
  if (date.getMonth() !== mo - 1 || date.getDate() !== d || date.getHours() !== h || date.getMinutes() !== min) refuse(`There is no ${text}.`);
  return { due: date.getTime(), timed: Boolean(m[4]) };
}
// An issue is a conversation until the person accepts or rejects it:
//   jiyu (Jiyu's turn), review (Jiyu proposes, the person decides), then accepted: waiting (for a factory to start),
//   handed (a factory has it), yours (the person does it), complete (with a summary), archived.
// The person closes an accepted one with `done`: complete, but without a summary until Jiyu has done what is left.
// `needs` on an accepted one: it can't go on without the person. `ready`: Jiyu's message that offers it to them to try. `hold`: the person wants to think again.
// The thread holds messages ({ text }) and what happened ({ event }). Accepting, rejecting and holding are always the person's.
const OPEN = ["jiyu", "review", "waiting", "handed", "yours"];
function issueOf(home, id, ...allowed) {
  const issue = home.issues.find((x) => String(x.id) === id && x.status !== "archived") ?? refuse(`No issue "${id ?? ""}".`);
  const wanted = allowed.length ? allowed : OPEN;
  if (!wanted.includes(issue.status)) refuse(`Issue ${id} is "${issue.status}"; this needs ${wanted.join(" or ")}.`);
  return issue;
}
const write = (issue, by, words) => { const text = short(words.join(" "), by === "person" ? 5000 : 1000, "A message"); issue.thread.push({ by, text, at: Date.now() }); return text; };
// Pictures the person pasted on Home. They go when their issue is put away.
const IMAGES = path.join(STATE, "images");
// So do those no issue shows that never got sent, after a day.
function dropImages() {
  let names = [];
  try { names = fs.readdirSync(IMAGES); } catch { return; }
  const { issues } = loadHome(), said = (away) => JSON.stringify(issues.filter((x) => (x.status === "archived") === away));
  const shown = said(false) + JSON.stringify(projects().map((p) => load(p).chat ?? [])), gone = said(true);
  for (const file of names.map((name) => path.join(IMAGES, name))) {
    if (!shown.includes(file) && (gone.includes(file) || Date.now() - fs.statSync(file).mtimeMs > 86400000)) fs.rmSync(file, { force: true });
  }
}
// The first line of an issue in words, for a line about it.
const nameOf = (issue) => (issue.text.replace(/`\/[^`\n]+\.(?:png|jpe?g|gif|webp)`|\/\S+\/factory\/images\/\d+\.png/gi, "[Image]").split("\n").find((line) => line.trim() && !/^\/.+\.(png|jpe?g|gif|webp)$/i.test(line)) ?? "Picture").slice(0, 80);
// Jiyu answers what the person last said, not what they said before it.
const expectRead = (issue) => { if (isJiyu() && issue.inbox && !issue.inbox.taken) refuse(`Issue ${issue.id} has something new from the person. Read it first: ${SELF} home take ${issue.id}`); };
const leave = (home, issue) => { if (home.on === issue.id) home.on = null; };
const happened = (issue, event, by = "person") => { issue.thread.push({ by, event, at: Date.now() }); };
const complete = (home, issue, summary, inbox = null) => {
  if (issue.hold) refuse(`Issue ${issue.id} is on hold.`);
  Object.assign(issue, { status: "complete", summary, needs: false, ready: false, inbox });
  leave(home, issue);
};
const isHeld = (project, id) => Boolean(load(project).handed?.some((x) => String(x.issue) === String(id)));
// Tells the manager who has an issue. Returns what Jiyu should know about it.
function tellHolder(issue, text) {
  const state = load(issue.project), manager = state.handed?.find((x) => x.issue === issue.id)?.manager;
  if (!manager) return "";
  const sent = exec("hc", ["send", managerRef(state, manager).terminal, `${NEWS} ${text}`], { timeout: 20000 }).code === 0;
  return sent ? `\n${issue.project}'s manager has been told.` : `\n${issue.project}'s manager could NOT be told. Tell them: ${text}`;
}
// Second thoughts about an accepted issue: its factory stops until the person resumes it.
function holdIssue(id, hold) {
  const issue = changeHome((home) => {
    const issue = issueOf(home, id, "waiting", "handed");
    if (Boolean(issue.hold) === hold) refuse(`Issue ${id} is ${hold ? "already" : "not"} on hold.`);
    issue.hold = hold;
    leave(home, issue);
    happened(issue, hold ? "hold" : "resumed");
    return issue;
  });
  let told = "";
  if (issue.status === "handed") {
    mutate(issue.project, (s) => { const at = s.handed?.find((x) => x.issue === issue.id); if (at) at.hold = hold; });
    told = tellHolder(issue, hold ? `The person put issue ${id} on hold (${nameOf(issue)}). Start nothing new for it and merge or publish nothing from it. Stop work in progress at a safe point and keep its files.`
      : `The person resumed issue ${id} (${nameOf(issue)}). Go on with it when it fits.`);
  }
  if (!isJiyu()) tellJiyu(`The person ${hold ? "put on hold" : "resumed"} issue ${id}: ${issue.text}${told}${hold ? "" : issue.status === "waiting" ? `\nHand it over: ${SELF} home hand ${id} --project ${issue.project ?? "<p>"} "<goal, reasons, limits>"` : ""}`);
  say(`Issue ${id} is ${hold ? "on hold" : "going again"}.${told}`);
}
// The person has what they needed from it. What Jiyu offered with --ready is what they say yes to, and nothing else.
// `seen`: how many messages they had in front of them. Jiyu does what is left, then sums it up.
function doneIssue(id, seen) {
  let handed = false;
  const issue = changeHome((home) => {
    const issue = issueOf(home, id, "waiting", "handed", "yours");
    if (seen !== undefined && issue.thread.slice(Number(seen)).some((m) => m.text && m.by !== "person")) refuse("There is a new message in it. Read that first.");
    handed = issue.status === "handed";
    const offered = issue.ready || null;
    if (!isJiyu()) toJiyu(issue);
    complete(home, issue, null, issue.inbox);
    Object.assign(issue, { offered });
    happened(issue, "done");
    return issue;
  });
  let told = "";
  if (handed) {
    mutate(issue.project, (s) => { const at = s.handed?.find((x) => x.issue === issue.id); if (at) at.done = true; });
    told = tellHolder(issue, `The person is done with issue ${id} (${nameOf(issue)}). Stop work on it at a safe point and keep its files. Start and merge nothing more for it, except what Jiyu asks. Tell Jiyu what is left out.`);
  }
  if (hasMail()) deliverLater(issue.urgent);
  say(`Issue ${id} is done.${told}`);
}
function rejectIssue(id) {
  const issue = changeHome((home) => {
    const issue = issueOf(home, id, "jiyu", "review", "waiting", "handed");
    if (["waiting", "handed"].includes(issue.status) && !issue.hold) refuse(`Issue ${id} is accepted. Put it on hold first.`);
    const had = { ...issue };
    Object.assign(issue, { status: "archived", hold: false, inbox: null });
    leave(home, issue);
    happened(issue, "rejected");
    return had;
  });
  dropImages();
  let told = "";
  if (issue.status === "handed") {
    told = tellHolder(issue, `The person rejected issue ${id} (${nameOf(issue)}). Drop it: start and merge nothing more for it. Tell Jiyu what was already merged; undo or delete nothing without asking.`);
    mutate(issue.project, (s) => { s.handed = (s.handed ?? []).filter((x) => x.issue !== issue.id); });
  }
  if (!isJiyu()) tellJiyu(`The person rejected issue ${id}: ${issue.text}${told}`);
  say(`Issue ${id} is rejected.${told}`);
}
const HOME = {
  brief: (home, words, { none }) => { home.briefing = none ? null : { text: short(words.join(" "), 600, "A briefing"), at: Date.now() }; },
  issue: (home, words, { due }) => {
    const id = Math.max(0, ...home.issues.map((x) => x.id)) + 1, by = isJiyu() ? "jiyu" : "person", text = short(words.join(" "), by === "person" ? 5000 : 600, "An issue");
    const issue = { id, text, by, status: "jiyu", thread: [], needs: false, project: null, summary: null, at: Date.now(), ...(due ? dueDate(due) : { due: null, timed: false }) };
    home.issues.push(issue);
    if (by === "person") { toJiyu(issue, 0); return { ring: true }; }
    return `Issue ${id} added.`;
  },
  propose: (home, [id, ...words], { project }) => {
    const issue = issueOf(home, id, "jiyu", "review");
    if (project) load(project);
    expectRead(issue);
    write(issue, "jiyu", words);
    leave(home, issue);
    Object.assign(issue, { project: project ?? issue.project, status: "review" });
    return "On Home for the person to accept, reject or answer.";
  },
  // A message in an issue. The person's hands a proposal back to Jiyu; --needs says Jiyu's needs their answer, --ready that it is theirs to try.
  reply: (home, [id, ...words], { needs, ready }) => {
    const issue = issueOf(home, id, ...OPEN, "complete");
    if (issue.summary) refuse(`Issue ${id} is complete. Open a new one.`);
    if (isJiyu()) {
      expectRead(issue);
      if (needs && ready) refuse("Pass --needs for a question or --ready for something to try, not both.");
      if ((needs || ready) && !["waiting", "handed", ...(needs ? ["complete"] : [])].includes(issue.status)) refuse("--needs and --ready are for an accepted issue. Before that: home propose.");
      const text = write(issue, "jiyu", words);
      if (needs || ready) Object.assign(issue, { needs: true, ready: ready ? text : false });
      leave(home, issue);
      return;
    }
    toJiyu(issue);
    write(issue, "person", words);
    if (issue.status === "review") issue.status = "jiyu";
    Object.assign(issue, { needs: false, ready: false });
    return { ring: true, now: issue.urgent };
  },
  accept: (home, [id]) => {
    const issue = issueOf(home, id, "review");
    if (!isJiyu()) toJiyu(issue);
    issue.status = "waiting";
    happened(issue, "accepted");
    return { ring: Boolean(issue.inbox), now: issue.urgent };
  },
  // Jiyu picks up an issue: what is new in it, and what to do. Home shows Jiyu on it until Jiyu answers. The rest rings again.
  take: (home, [id]) => {
    if (!isJiyu()) refuse("Only Jiyu takes an issue. A manager's is: take <n>.");
    const issue = issueOf(home, id, ...OPEN, "complete"), { inbox } = issue, fresh = inbox ? issue.thread.slice(inbox.from) : [];
    const unfinished = issue.status === "complete" && !issue.summary;
    if (issue.status !== "complete" || unfinished) home.on = issue.id;
    issue.inbox = unfinished ? { at: inbox?.at ?? Date.now(), from: issue.thread.length, taken: true, rung: true } : null;
    for (const x of home.issues) if (x.inbox && !x.inbox.taken) x.inbox.rung = false;
    const said = [...(inbox?.from === 0 && issue.by === "person" ? [issue.text] : []), ...fresh.filter((m) => m.by === "person").map((m) => m.text ?? `(${m.event})`)];
    const next = unfinished ? `The person is done with it. ${issue.offered ? `They said yes to what this message names, and nothing else:\n${issue.offered}\n\nDo that.` : "Nothing was offered to them, so Done itself approves nothing: only close it."}${issue.project && isHeld(issue.project, issue.id) ? ` ${issue.project} was told to stop at a safe point: ask what is left out.` : ""} Then: ${SELF} home complete ${id} "<what happened, and what was left out>"`
      : issue.status === "complete" ? `It was completed before you read this. If it needs more: ${SELF} home issue "...", or ${SELF} tell --project ${issue.project ?? "<p>"} "..."`
      : issue.hold ? "It is on hold: only answer." : issue.status === "yours" ? "The person does this one. Answer if they asked something."
      : ["jiyu", "review"].includes(issue.status) ? `Look into it, then: ${SELF} home propose ${id} "<your thoughts, concerns and plan>" [--project p]. Hand nothing over before they accept.`
        : issue.status === "handed" ? `${issue.project} has it. Pass on what it needs: ${SELF} tell --project ${issue.project} "...". Answer: ${SELF} home reply ${id} "..."`
          : `Accepted. Hand it over: ${SELF} home hand ${id} --project ${issue.project ?? "<p>"} "<goal, reasons, limits>". Or do it yourself and: ${SELF} home complete ${id} "<what happened>". Answer: ${SELF} home reply ${id} "..."`;
    return { say: `Issue ${id}${issue.urgent ? ", urgent" : ""}: ${nameOf(issue)}\n${said.length ? `New from the person:\n${said.join("\n\n")}` : "Nothing new from the person."}\n\n${next}`, ring: true };
  },
  // The person wants this one before the others.
  urgent: (home, [id]) => {
    const issue = issueOf(home, id, "jiyu", "review", "waiting", "handed");
    issue.urgent = !issue.urgent;
    if (!issue.urgent || isJiyu() || issue.status === "review" || issue.hold) return;
    toJiyu(issue);
    return { ring: true, now: true };
  },
  yours: (home, [id]) => {
    const issue = issueOf(home, id, "jiyu", "review", "waiting");
    if (issue.hold) refuse(`Issue ${id} is on hold.`);
    expectRead(issue);
    leave(home, issue);
    issue.status = "yours";
    happened(issue, "yours", "jiyu");
  },
  complete: (home, [id, ...words]) => {
    const issue = issueOf(home, id, "waiting", "handed", "yours", "complete");
    if (issue.summary) refuse(`Issue ${id} is complete already.`);
    expectRead(issue);
    complete(home, issue, short(words.join(" "), 600, "A summary"));
  },
  // The person puts away what is complete.
  archive: (home, [id]) => {
    const issue = issueOf(home, id, "complete");
    if (!issue.summary) refuse("Jiyu finishes it first.");
    Object.assign(issue, { status: "archived", inbox: null });
    const old = home.issues.filter((x) => x.status === "archived").slice(0, -50);
    home.issues = home.issues.filter((x) => !old.includes(x));
  },
  sections: (home, ids) => {
    const wrong = ids.filter((id) => !Object.hasOwn(SECTIONS, id));
    if (!ids.length || wrong.length || new Set(ids).size !== ids.length) refuse(`Pass each section to show once, in order: ${Object.keys(SECTIONS).join(" ")}.`);
    if (!ids.includes("inbox")) refuse("The inbox always shows: it holds what waits for the person.");
    home.sections = ids;
  },
  title: (home, [id, ...words], { none }) => {
    if (!Object.hasOwn(SECTIONS, id ?? "")) refuse(`No section "${id ?? ""}". There is: ${Object.keys(SECTIONS).join(", ")}.`);
    if (none) delete home.titles[id]; else home.titles[id] = short(words.join(" "), 32, "A title");
  },
  seen: (home) => { home.seen = Date.now(); },
  // The person opened their chat with a manager: "project/manager".
  read: (home, [key]) => { (home.read ??= {})[key ?? refuse("Which chat?")] = Date.now(); },
};
commands.home = ({ values, positionals: [what, ...words] }) => {
  if (!what) {
    const { sections, titles, ...home } = loadHome();
    return say(JSON.stringify({ ...home, jiyu: loadJiyu()?.terminal ?? null, sections: sections.map((id) => ({ id, title: titles[id] ?? SECTIONS[id] })) }, null, 2));
  }
  // An approval here counts as the person's, so an agent of a factory can't give one.
  if (isWorking()) refuse("Home is the person's and Jiyu's. Use: report, learn, measure or ask.");
  if (what === "hand") return handOver(words, values);
  if (what === "done") return doneIssue(...words);
  if (what === "hold" || what === "resume") return holdIssue(words[0], what === "hold");
  if (what === "reject") return rejectIssue(words[0]);
  if (!Object.hasOwn(HOME, what)) refuse(`No "home ${what}". There is: ${Object.keys(HOME).join(", ")}, hand, hold, resume, reject, done.`);
  const result = changeHome((home) => HOME[what](home, words, values));
  if (what === "archive") dropImages();
  if (what === "complete") for (const name of projects()) if (isHeld(name, words[0])) mutate(name, (s) => { s.handed = s.handed.filter((x) => String(x.issue) !== words[0]); });
  if (result?.ring && hasMail()) deliverLater(result.now);
  say(typeof result === "string" ? result : result?.say ?? "Home updated.");
};
// Gives an accepted issue to a factory. Its manager sees it in `factory status` and picks the moment.
function handOver([id, ...words], { project, manager }) {
  if (!project) refuse("Pass --project.");
  const text = short(words.join(" "), 4000, "What to hand over"), boss = managerRef(load(project), manager);
  changeHome((home) => {
    const issue = issueOf(home, id, "waiting");
    if (issue.hold) refuse(`Issue ${id} is on hold until the person resumes it.`);
    expectRead(issue);
    leave(home, issue);
    Object.assign(issue, { status: "handed", project });
    happened(issue, "handed", "jiyu");
  });
  mutate(project, (s) => { (s.handed ??= []).push({ issue: Number(id), text, manager: manager ?? LEAD, at: Date.now() }); });
  if (RESTING.has(wordOf(liveTerminals().get(boss.terminal)))) must("hc", ["send", boss.terminal, `${NEWS} there is new work the person approved. Run: ${SELF} status`]);
  say(`${project} has it. Its manager starts it when it fits the work in hand.`);
}

// ---- How a factory is doing, in its manager's words: reports, measures of success, and what it learns

const KINDS = { win: "Win", setback: "Setback", blocker: "Blocker" };
commands.report = ({ values, positionals: [kind, ...words] }) => {
  if (!Object.hasOwn(KINDS, kind ?? "")) refuse(`Report what? ${Object.keys(KINDS).join(", ")}.`);
  if (values.issue && kind !== "win") refuse("--issue completes an issue, so it goes with a win.");
  const project = currentProject(values.project), text = short(words.join(" "), 400, "A report"), next = values.next ? short(values.next, 200, "Next") : null;
  const id = chosenManager(load(project), values);
  if (values.issue) changeHome((home) => {
    // It may have been completed or archived on Home while the project still holds it. Only the report is left then.
    const closed = load(project).handed?.some((x) => String(x.issue) === values.issue)
      && home.issues.find((x) => String(x.id) === values.issue && ["complete", "archived"].includes(x.status));
    const issue = closed || issueOf(home, values.issue, "handed");
    if (issue.project !== project) refuse(`Issue ${values.issue} is ${issue.project}'s.`);
    if (!closed) complete(home, issue, text);
  });
  const who = mutate(project, (s) => {
    s.reports = [...(s.reports ?? []), { at: Date.now(), manager: id, kind, text, next }].slice(-100);
    if (values.issue) s.handed = (s.handed ?? []).filter((x) => String(x.issue) !== values.issue);
    return titleOf(managerRef(s, id));
  });
  tellJiyu(`${KINDS[kind]} from ${project}'s ${who}: ${text}${next ? `\nNext: ${next}` : ""}${values.issue ? `\nCompletes issue ${values.issue}.` : ""}`, kind === "blocker");
  say(`Reported.${kind === "blocker" ? ` If you need an answer to go on, also run: ${SELF} ask` : ""}`);
};
const hasAgent = (t) => ["claude-code", "claude", "codex", "pi", "opencode", "opencode2"].includes(t?.status?.app ?? t?.agent ?? path.basename(t?.argv?.[0] ?? ""));
function identities(live = liveTerminals()) {
  const all = [{ name: "person", role: "owner", above: null, project: null, model: null, terminal: null, state: "working" }];
  const add = (name, role, above, project, model, terminal, cut = null) => {
    let t = live.get(terminal);
    if (t && !hasAgent(t)) [t, terminal] = []; // its agent has left: only a shell is there
    const word = wordOf(t);
    all.push({ name, role, above, project, model: model ?? null, terminal: terminal ?? null,
      state: !t || t.state !== "live" ? "not running" : cut ? "cut off" : word === "blocked" ? "blocked" : RESTING.has(word) ? "resting" : "working" });
  };
  add("jiyu", "assistant", "person", null, config.jiyu.model, loadJiyu()?.terminal);
  for (const s of projects().map(load)) {
    for (const m of managersOf(s)) {
      add(`${s.project}/${m.id}`, "manager", "jiyu", s.project, config.roles.manager.model, m.terminal);
      const identity = all.find((x) => x.name === `${s.project}/${m.id}`);
      if (identity) identity.title = titleOf(m);
    }
    for (const t of s.tasks) {
      const above = `${s.project}/${ownerOf(t)}`, role = config.roles[t.role];
      add(`${s.project}/${t.id}`, role?.prompt === "planner" || t.role === "planner" ? "planner" : "worker", above, s.project,
        t.model ?? role?.model, t.terminal, live.has(t.terminal) && cutOff(s.project, t, "terminal", live));
      if (t.reviewer) add(`${s.project}/${t.id}/review`, "reviewer", above, s.project, config.roles.reviewer.model,
        t.reviewer, live.has(t.reviewer) && cutOff(s.project, t, "reviewer", live));
    }
  }
  for (const [terminal, brief] of live) if (hasAgent(brief) && !all.some((x) => x.terminal === terminal)) {
    let t = brief;
    if (!t.pid) try { t = { ...brief, ...JSON.parse(exec("hc", ["get", "--json", terminal], { timeout: 100 }).out) }; } catch {}
    live.set(terminal, t);
    const argv = t.foreground?.argv ?? [], flag = argv.findIndex((x) => x === "--model" || x === "-m");
    add(`session/${terminal}`, "session", "person", null, t.model ?? (flag < 0 ? null : argv[flag + 1]), terminal);
  }
  for (const x of all.filter((x) => x.role === "session")) {
    const parent = live.get(x.terminal).parent, above = parent ? all.find((x) => x.terminal === parent) : null;
    if (above) x.above = above.name;
    x.notFromFactory = Boolean(above);
  }
  return all;
}
const identityAt = (terminal, live) => {
  if (!terminal || (live.has(terminal) && !hasAgent(live.get(terminal)))) return { name: "person", terminal: terminal ?? null };
  const relevant = new Map();
  for (let t = terminal; live.has(t) && !relevant.has(t); t = live.get(t).parent) relevant.set(t, live.get(t));
  return identities(relevant).find((x) => x.terminal === terminal) ?? { name: "unknown" };
};

// factory's own delivery process runs none of the commands checked here, so it has no outcome of its own.
function processCaller() {
  const until = Date.now() + 300;
  const read = (cmd, args) => {
    const remaining = until - Date.now();
    if (remaining <= 0) throw new Error("caller lookup timed out");
    const r = exec(cmd, args, { timeout: remaining, killSignal: "SIGKILL" });
    if (r.code !== 0) throw new Error("caller lookup unavailable");
    return r.out;
  };
  const rows = new Map(read("ps", ["-axo", "pid=,ppid=,comm="]).split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    return m ? [[Number(m[1]), { parent: Number(m[2]), command: m[3] }]] : [];
  }));
  const isApp = (pid) => /(?:^|\/)Herdr$/.test(rows.get(pid)?.command ?? "");
  // Home's mods are the app's own children: no terminal can be in between, so hc isn't asked.
  if (isApp(process.ppid) && rows.get(process.ppid).parent === 1) return { name: "person" };
  const chain = new Set();
  for (let pid = process.pid; rows.has(pid) && !chain.has(pid); pid = rows.get(pid).parent) chain.add(pid);
  const get = (terminal) => JSON.parse(read("hc", ["get", "--json", terminal]));
  const claimed = process.env.HC_TERMINAL_ID;
  let own;
  if (claimed) {
    try { own = get(claimed); } catch {}
    if (own?.pid && chain.has(own.pid)) return identityAt(claimed, new Map([[claimed, own]]));
  }
  // machine/t7 is on another machine: its pid means nothing here.
  const live = new Map(JSON.parse(read("hc", ["ls", "--json"])).terminals.filter((t) => !t.address.includes("/")).map((t) => [t.address, t]));
  for (const [terminal, brief] of live) {
    const t = terminal === claimed && own ? { ...brief, ...own } : brief.pid ? brief : { ...brief, ...get(terminal) };
    live.set(terminal, t);
  }
  // Walk nearest first: an app ancestor never overrides a terminal in the chain.
  for (const pid of chain) {
    const terminal = [...live].find(([, t]) => t.pid === pid)?.[0];
    if (terminal) return identityAt(terminal, live);
  }
  if ([...chain].some(isApp)) return { name: "person" };
  return { name: "unknown" };
}

function logCaller(command, args) {
  const subcommand = command === "home" ? args.positionals[0] : null;
  if (command === "home" ? ![...Object.keys(HOME), "hand", "hold", "resume", "reject", "done"].includes(subcommand)
    : !["chat", "allow", "deny", "answer", "tell", "raise", "take", "report", "ask", "verdict", "sector"].includes(command) && args.values.sector === undefined) return;
  try {
    let found;
    try { found = processCaller(); } catch { found = { name: "unknown" }; }
    const terminal = process.env.HC_TERMINAL_ID;
    const claimed = terminal ? found.terminal === terminal ? found : identityAt(terminal, new Map()) : { name: "person" };
    if (found.name !== "unknown" && found.name === claimed.name) return;
    const registered = found.name === "jiyu" || Boolean(found.project);
    const wouldRefuse = registered && (["allow", "deny"].includes(command)
      || ((command === "home" || command === "sector" || args.values.sector !== undefined) && found.name !== "jiyu")
      || (command === "chat" && !(found.project === currentProject(args.values.project) && caller(load(found.project), found.terminal))));
    const dir = `${STATE}-callers`, file = path.join(dir, "log.jsonl");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    fs.appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), command, subcommand,
      claimed: claimed.name, found: found.name, wouldRefuse }) + "\n", { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    const lines = fs.readFileSync(file, "utf8").trimEnd().split("\n");
    if (lines.length > 1000) fs.writeFileSync(file, lines.slice(-1000).join("\n") + "\n");
  } catch {}
}

commands.who = ({ values, positionals: [terminal] }) => {
  if (!terminal) {
    const hidden = new Set();
    if (!values.all) for (const s of projects().map(load)) for (const t of s.tasks) if (t.archived || t.status === "done") {
      hidden.add(`${s.project}/${t.id}`);
      hidden.add(`${s.project}/${t.id}/review`);
    }
    const all = identities().filter((x) => x.state !== "not running" || !hidden.has(x.name));
    if (values.json) return say(JSON.stringify(all, null, 2));
    const shown = new Set();
    const show = (x, depth) => {
      if (shown.has(x.name)) return;
      shown.add(x.name);
      say(`${"  ".repeat(depth)}${[x.name, x.title ?? x.role, x.model, x.terminal, x.state, x.notFromFactory && "not from factory"].filter(Boolean).join(" | ")}`);
      for (const child of all.filter((child) => child.above === x.name)) show(child, depth + 1);
    };
    show(all[0], 0);
    for (const x of all) if (!shown.has(x.name)) show(x, 0);
    return;
  }
  // The factory-toast mod consumes this terminal-specific JSON.
  const line = (text) => text?.split("\n").find((x) => x.trim())?.slice(0, 200) ?? "";
  if (loadJiyu()?.terminal === terminal) {
    const home = loadHome(), issue = home.issues.find((x) => x.id === home.on);
    return say(JSON.stringify({ name: "Jiyu", on: issue ? nameOf(issue) : "" }));
  }
  for (const s of projects().map(load)) {
    const of = `${s.project[0].toUpperCase()}${s.project.slice(1)}'s`, m = managersOf(s).find((m) => m.terminal === terminal);
    if (m) return say(JSON.stringify({ name: titleOf(m).toLowerCase().includes(s.project.toLowerCase()) ? titleOf(m) : `${of} ${titleOf(m)}`, on: line((m.id === LEAD ? s : m).question?.text) }));
    const t = s.tasks.find((t) => [t.terminal, t.reviewer].includes(terminal));
    if (t) return say(JSON.stringify({ name: `${of} ${t.id} ${t.reviewer === terminal ? "review" : "task"}`, on: "" }));
  }
  say("null");
};
// Who a terminal's last turn answered: "person" when they wrote to it in that turn, else "agent".
// The factory-toast mod asks, so that agents talking to each other don't notify the person.
commands.heard = ({ positionals: [terminal] }) => {
  const states = projects().map(load), jiyu = loadJiyu();
  const boss = states.flatMap((s) => managersOf(s).map((m) => ({ ...m, repo: s.repo }))).find((m) => m.terminal === terminal);
  const own = jiyu?.terminal === terminal ? { session: jiyu.session, repo: JIYU_DIR } : boss;
  if (!own) return say(states.some((s) => s.tasks.some((t) => [t.terminal, t.reviewer].includes(terminal))) ? "agent" : "person");
  let log;
  try { log = fs.openSync(path.join(sessionDir(fs.realpathSync(own.repo)), `${own.session}.jsonl`), "r"); } catch { return say("person"); }
  const size = fs.fstatSync(log).size, tail = Buffer.alloc(Math.min(size, 8_000_000));
  fs.readSync(log, tail, 0, tail.length, size - tail.length);
  fs.closeSync(log);
  let ended = false, person = false;
  for (const line of tail.toString().split("\n")) {
    let x;
    try { x = JSON.parse(line); } catch { continue; }
    if (x.type === "assistant" && x.message?.stop_reason === "end_turn") { ended = true; continue; }
    const queued = x.type === "attachment" && x.attachment?.type === "queued_command";
    if (x.isMeta || x.isSidechain || !(queued || x.type === "user")) continue;
    const content = queued ? x.attachment.prompt : x.message?.content;
    const text = (typeof content === "string" ? content : (content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n")).trim();
    if (!text) continue;
    if (ended) { ended = false; person = false; }
    // A long message from an agent arrives wrapped as pasted text.
    if (!/^(?:<pasted_content[^>]*>\s*)?(<hc |<task-notification|<local-command|From Home:|This session is being continued|Your terminal restarted)/.test(text)) person = true;
  }
  say(person ? "person" : "agent");
};
commands.take = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project);
  const again = mutate(project, (s) => {
    const at = s.handed?.find((x) => String(x.issue) === id) ?? refuse(`No work "${id ?? ""}" from Jiyu.`), again = Boolean(at.taken);
    if (at.done) refuse(`The person is done with issue ${id}. Do only what Jiyu asks for it.`);
    if (at.hold) refuse(`Issue ${id} is on hold until the person resumes it.`);
    at.taken ??= Date.now();
    return again;
  });
  if (!again) changeHome((home) => { const issue = home.issues.find((x) => String(x.id) === id); if (issue) happened(issue, "started", "factory"); });
  say(`Yours. When it is done and works: ${SELF} report win "..." --issue ${id}`);
};
// What shows that the product works, agreed with the person, and where each stands.
commands.measure = ({ values, positionals: [what, ...words] }) => {
  const project = currentProject(values.project);
  if (what === "set") {
    if (!words.length || words.length > 3) refuse("Pass one to three measures, each in quotes.");
    mutate(project, (s) => { s.measures = words.map((x) => { const text = short(x, 160, "A measure"); return s.measures?.find((m) => m.text === text) ?? { text, result: null, at: null }; }); });
  } else if (what) mutate(project, (s) => Object.assign(s.measures?.[Number(what) - 1] ?? refuse(`No measure "${what}".`), { result: short(words.join(" "), 200, "A result"), at: Date.now() }));
  const { measures = [] } = load(project);
  say(measures.length ? measures.map((m, i) => `${i + 1}. ${m.text}: ${m.result ?? "not measured yet"}`).join("\n") : `None yet. Propose two or three with ${SELF} ask; once the person approves: ${SELF} measure set "..." "..."`);
};
commands.learn = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project), state = load(project), who = titleOf(managerRef(state, chosenManager(state, values)));
  if (id) {
    const result = short(values.result, 300, "--result");
    const lesson = mutate(project, (s) => Object.assign(s.lessons?.find((x) => String(x.id) === id) ?? refuse(`No lesson "${id}".`), { result, checked: Date.now() }));
    tellJiyu(`${project}'s ${who} checked lesson ${id} (${lesson.weakness}). It tried: ${lesson.change}\nResult: ${result}`);
    return say("Recorded.");
  }
  const lesson = { weakness: short(values.weakness, 300, "--weakness"), evidence: short(values.evidence, 400, "--evidence"), change: short(values.change, 300, "--change") };
  const n = mutate(project, (s) => { const n = Math.max(0, ...(s.lessons ?? []).map((x) => x.id)) + 1; (s.lessons ??= []).push({ id: n, at: Date.now(), ...lesson, result: null }); return n; });
  tellJiyu(`Lesson ${n} from ${project}'s ${who}.\nWeakness: ${lesson.weakness}\nEvidence: ${lesson.evidence}\nWill change: ${lesson.change}`);
  say(`Recorded. Once you can tell whether it helped: ${SELF} learn ${n} --result "..."`);
};
// Lessons from one factory that help the others. Jiyu chooses them.
commands.lessons = ({ values, positionals: [what, ...words] }) => {
  if (what === "add") changeHome((home) => { home.lessons.push({ id: Math.max(0, ...home.lessons.map((x) => x.id)) + 1, text: short(words.join(" "), 400, "A lesson"), from: values.project ?? null }); });
  else if (what === "drop") changeHome((home) => { const at = home.lessons.findIndex((x) => String(x.id) === words[0]); if (at < 0) refuse(`No lesson "${words[0] ?? ""}".`); home.lessons.splice(at, 1); });
  else if (what) refuse("lessons, lessons add <text> or lessons drop <n>.");
  say(loadHome().lessons.map((x) => `${x.id}. ${x.text}${x.from ? ` (from ${x.from})` : ""}`).join("\n") || "None yet.");
};
// From the record, not from anyone's account. Work a reviewer looked at counts; `from` leaves out what finished earlier.
function performance(state, from = 0) {
  const done = state.tasks.filter((t) => t.status === "done" && t.since > from && (t.rounds > 0 || t.reviewed)), roles = {};
  // A role counts apart for each model it ran. A record without a model had the role's default.
  const pair = ({ role, model }) => { const m = model ?? config.roles[role]?.model; return m ? `${role} (${m})` : role; };
  const tally = (name) => (roles[name] ??= { finished: 0, passed: 0, cut: 0 });
  for (const t of done) {
    const reviews = t.reviews ?? [], first = new Map(); // each pair's own first review
    // A task from before every review was recorded counts whole, for one pair.
    if (reviews.length && reviews.filter((r) => r.verdict === "changes").length === t.rounds) {
      for (const r of reviews) if (!first.has(pair(r))) first.set(pair(r), r.verdict === "approve");
    } else first.set(pair(reviews[0] ?? t), !t.rounds);
    for (const [name, passed] of first) { tally(name).finished++; if (passed) tally(name).passed++; }
    for (const name of new Set((t.runs ?? []).filter((r) => r.cut).map(pair))) tally(name).cut++;
  }
  return { finished: done.length, passed: done.filter((t) => !t.rounds).length, sentBack: done.reduce((n, t) => n + t.rounds, 0),
    failedChecks: state.tasks.reduce((n, t) => n + (t.failedChecks ?? 0), 0), roles };
}
commands.performance = ({ values }) => {
  const state = load(currentProject(values.project)), all = performance(state), lines = [
    `${all.passed} of ${all.finished} reviewed tasks passed their first review; ${all.sentBack} times sent back; ${all.failedChecks} failed checks at merge; ${state.runs} agent launches.`,
    `By role: ${Object.entries(all.roles).map(([name, r]) => `${name} ${r.passed}/${r.finished}${r.cut ? `, ${r.cut} cut off and moved` : ""}`).join("; ") || "nothing yet"}`];
  for (const x of state.lessons ?? []) {
    const after = performance(state, x.at);
    lines.push(`Lesson ${x.id}: ${x.weakness}\n  change: ${x.change}\n  result: ${x.result ?? "open"}; since then ${after.passed} of ${after.finished} passed their first review`);
  }
  const sent = state.tasks.flatMap((t) => (t.reviews ?? []).filter((r) => r.verdict === "changes").map((r) => ({ id: t.id, ...r }))).sort((a, b) => b.at - a.at).slice(0, 10);
  if (sent.length) lines.push("Why work was sent back, latest first:", ...sent.map((r) => `- ${r.id} (${r.role}): ${r.notes.replace(/\n/g, "\n  ")}`));
  say(lines.join("\n"));
};
// What a manager still owes: shown in its status, so it comes up in the course of the work.
function owed(state, me) {
  const lines = (state.handed ?? []).filter((x) => x.manager === me).map((x) => (x.done ? `The person is done with issue ${x.issue}. Start and merge nothing for it, except what Jiyu asks.` : x.hold ? `On hold by the person: issue ${x.issue}. Start and merge nothing for it until they resume it.` : x.taken ? `From Jiyu, in hand: ${x.issue}. When it works: ${SELF} report win "..." --issue ${x.issue}`
    : `New from Jiyu, approved by the person. Start it when it fits the work in hand, then run: ${SELF} take ${x.issue}\n  ${x.text.replace(/\n/g, "\n  ")}`));
  const since = (at) => state.tasks.filter((t) => t.status === "done" && t.since > at && ownerOf(t) === me).length;
  const last = (list) => list?.at(-1)?.at ?? 0;
  const unreported = since(last(state.reports?.filter((r) => r.manager === me)));
  if (unreported >= 3) lines.push(`${unreported} tasks finished since your last report. If they add up to something the person should know: ${SELF} report`);
  if (me === LEAD && !state.measures?.length) lines.push(`No measures of success yet: ${SELF} measure`);
  if (me === LEAD && since(last(state.lessons)) >= 5) lines.push(`Time to look for your biggest weakness: ${SELF} performance, then ${SELF} learn`);
  return lines;
}

// Every factory at a glance: who runs it, what is open, and the questions in it.
commands.overview = () => {
  const live = liveTerminals(), names = projects();
  const mail = waiting(loadHome());
  if (mail.length) say(`Waiting for Jiyu on Home:\n${mail.map((x) => `- Issue ${x.id}${x.urgent ? ", urgent" : ""}: ${nameOf(x)}${x.inbox.taken ? " (done, waits for your summary)" : ""}`).join("\n")}\n`);
  if (!names.length) return say("No factories.");
  for (const name of names) {
    const s = load(name), open = s.tasks.filter((t) => !t.archived && t.status !== "done"), by = {};
    for (const t of open) by[t.status] = (by[t.status] ?? 0) + 1;
    say(`${name} [${s.status}] ${config.sectors[s.sector] ?? config.sectors[sectorOf()]}, ${s.repo}${s.repos?.length ? ` + ${s.repos.map((r) => r.id).join(", ")}` : ""}
  tasks: ${Object.entries(by).map(([k, n]) => `${n} ${k}`).join(", ") || "none open"}; ${active(s, live).length}/${s.maxWorkers} agents working, ${s.runs}/${s.maxRuns} launches used`);
    for (const m of managersOf(s)) {
      const question = m.id === LEAD ? s.question : m.question;
      say(`  ${titleOf(m)} (${m.id}): ${live.has(m.terminal) ? `${m.terminal} ${wordOf(live.get(m.terminal)) ?? "starting"}` : "not running"}${m.duty ? `, ${m.duty}` : ""}`);
      if (question) say(`    asks ${question.with === "jiyu" ? "Jiyu" : "the person"}: ${question.text.replace(/\n/g, "\n    ")}`);
    }
    if (s.summary && s.status === "finished") say(`  finished: ${s.summary}`);
  }
};

// Passes a question Jiyu can't settle on to the person, in Jiyu's words if given.
commands.raise = ({ values, positionals: words }) => {
  if (!values.project) refuse("Pass --project.");
  mutate(values.project, (s) => {
    const id = chosenManager(s, values), holder = id === LEAD ? s : managerRef(s, id);
    if (!holder.question) refuse(`${id} of ${s.project} has no open question.`);
    const { with: _, ...question } = holder.question;
    holder.question = { ...question, text: words.join(" ") || question.text, at: Date.now() };
    chatted(s, id, "manager", holder.question.text, holder.question.at);
  });
  say("On the board for the person. Their answer goes straight to the manager.");
};

// The person and a manager, on Home. The project keeps what they said; Jiyu reads along with the next news.
const chatted = (s, manager, by, text, at = Date.now()) => { s.chat = [...(s.chat ?? []), { by, manager, text, at }].slice(-200); };
const alsoJiyu = (text) => changeHome((home) => { home.news.push(text); });
commands.chat = ({ values, positionals: words }) => {
  const project = currentProject(values.project), state = load(project), me = caller(state), id = me ?? values.manager ?? LEAD, manager = managerRef(state, id);
  if (me) {
    const text = short(words.join(" "), 2000, "A message");
    mutate(project, (s) => chatted(s, id, "manager", text));
    alsoJiyu(`${project}'s ${titleOf(manager)} wrote to the person: ${text}`);
    return say("On Home for the person. Their answer arrives as your next message.");
  }
  if (isJiyu() || isWorking()) refuse(`This is between the person and a manager. Use: ${SELF} tell --project ${project} "..."`);
  const text = short(words.join(" "), 5000, "A message"), asked = (id === LEAD ? state : manager).question, answers = asked && asked.with !== "jiyu";
  if (!liveTerminals().has(manager.terminal)) refuse(`${titleOf(manager)} isn't running.`);
  if (exec("hc", ["send", manager.terminal, `${NEWS} the person ${answers ? "answers your question" : "writes"}:\n${text}\n\n${answers ? "Does it not settle your question? Then ask again. " : ""}Answer them on Home, if it needs one: ${SELF} chat "..."`], { timeout: 20000 }).code !== 0) refuse(`${titleOf(manager)} can't take a message now: its terminal waits for something. Look there first.`);
  mutate(project, (s) => {
    chatted(s, id, "person", text);
    if (answers) (id === LEAD ? s : managerRef(s, id)).question = null;
  });
  alsoJiyu(`The person ${answers ? `answered ${project}'s ${titleOf(manager)}, who asked: ${asked.text}\nTheir answer` : `wrote to ${project}'s ${titleOf(manager)}`}: ${text}`);
  say("Sent.");
};

// ---- A Claude agent's permission prompt, for the person to answer on Home

const MARKS = [
  [/\b(rm|rmdir|unlink|trash)\s|\bgit\s+(clean|reset\s+--hard|branch\s+-D)|--delete\b|\s-delete\b/, "Deletes"],
  [/\bgit\s+(-\S+\s+\S+\s+)*push\b/, "Pushes"],
  [/\bgh\s/, "GitHub"],
  [/\bsudo\s/, "Administrator"],
  [/\b(ssh|scp|rsync)\s/, "Another computer"],
  [/\b(deploy|nixos-rebuild|darwin-rebuild|wrangler|vercel)\b|\bpublish\b/, "Deploys"],
  [/\b(curl|wget)\s/, "Internet"],
  [/\bhc\s+(send|keys)\b/, "Types into a terminal"],
];
// Null when the whole command isn't known, or its prompt isn't a plain yes or no: then only the terminal will do.
function promptOf(terminal) {
  const { status, status_ms: since } = hcJson("get", terminal);
  if (status?.state !== "blocked" || status.kind !== "permission" || !status.msg?.startsWith("approve Bash: ")) return null;
  const command = status.msg.slice("approve Bash: ".length), rows = must("hc", ["read", terminal]).split("\n");
  const ask = rows.findLastIndex((row) => row.trim() === "Do you want to proceed?"), edges = rows.flatMap((row, i) => (i < ask && /^\s*╌{10,}\s*$/.test(row) ? [i] : [])).slice(-2);
  if (ask < 0 || edges.length < 2) return null;
  const bare = (text) => text.replace(/\s+/g, ""), shown = rows.slice(edges[0] + 1, edges[1]).map((row) => row.replace(/^\s*│/, "")).join("");
  if (bare(shown) !== bare(command)) return null; // cut short, or another prompt by now
  const options = rows.slice(ask + 1).map((row) => /^\s*❯?\s*(\d)\. (.+?)\s*$/.exec(row)).filter(Boolean);
  const allow = options.find((m) => m[2] === "Yes")?.[1], deny = options.find((m) => /^No\b/.test(m[2]))?.[1];
  if (!allow || !deny) return null;
  const title = rows.slice(0, edges[0]).findLast((row) => row.trim())?.trim() ?? "";
  // Why it asks, a paragraph each. One may count down to when it blocks by itself: that goes stale, so only the fact is kept.
  const why = rows.slice(edges[1] + 1, ask).map((row) => row.trim()).join("\n").split(/\n{2,}/).map((text) => text.trim()).filter(Boolean);
  const timed = (text) => /automatically\s+block/.test(text), reason = why.flatMap((text) => (timed(text) ? text.split(/\n(?=Claude Code will)/).filter((x) => !timed(x)) : [text])).join("\n");
  return { key: createHash("sha256").update(JSON.stringify([since, command, title])).digest("hex"), command, reason, expires: why.some(timed), title: title === "Bash command" ? "" : title, marks: MARKS.filter(([is]) => is.test(command)).map(([, mark]) => mark), allow, deny };
}
commands.approval = ({ positionals: [terminal] }) => say(JSON.stringify(promptOf(terminal)));
// Looks right before it presses. What stays: a prompt that changes in the milliseconds between, as hc can't press "only if".
// And whoever clears HC_TERMINAL_ID passes for the person, here and in `chat`: one Mac user runs all of them.
function settlePrompt(terminal, key, verdict) {
  if (isJiyu() || isWorking()) refuse("Only the person allows or denies a command.");
  const prompt = promptOf(terminal);
  if (prompt?.key !== key) refuse("It asks something else now. Look again before you decide.");
  must("hc", ["keys", terminal, prompt[verdict]]);
  for (let i = 0; i < 20; i++) {
    sleep(250);
    if (hcJson("get", terminal).status?.state !== "blocked" || promptOf(terminal)?.key !== key) return;
  }
  refuse("Its terminal didn't take the answer. Answer it there.");
}
commands.allow = ({ positionals: [terminal, key] }) => { settlePrompt(terminal, key, "allow"); say("Allowed."); };
// Denied, an agent just stops. This gets it going without the command.
commands.deny = ({ positionals: [terminal, key] }) => {
  settlePrompt(terminal, key, "deny");
  sleep(1000);
  const told = exec("hc", ["send", terminal, `${NEWS} the person denied that command. Don't do the same another way. Go on without it if you can; else say what you need it for and end your turn.`], { timeout: 20000 }).code === 0;
  say(told ? "Denied." : "Denied, but the agent could not be told to go on.");
};

commands.tell = ({ values, positionals: words }) => {
  const text = words.join(" ") || refuse("Tell them what?");
  const state = load(values.project ?? refuse("Pass --project.")), manager = managerRef(state, values.manager);
  if (!liveTerminals().has(manager.terminal)) refuse(`${titleOf(manager)} isn't running. Run: ${SELF} open ${state.project}`);
  must("hc", ["send", manager.terminal, `${isJiyu() ? "From Jiyu: " : ""}${text}`]);
  say(`Sent to ${state.project}'s ${titleOf(manager)}.`);
};

// What a task waits for must exist, not be shelved unfinished, and not wait for the task itself.
function checkAfter(state, id, after) {
  const seen = new Set();
  const visit = (dep) => {
    if (dep === id) refuse(`${id} would wait for itself.`);
    if (seen.has(dep)) return;
    seen.add(dep);
    const task = taskOf(state, dep);
    if (task.archived && task.status !== "done") refuse(`${dep} is archived and not done.`);
    task.after.forEach(visit);
  };
  after.forEach(visit);
}

commands.add = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project);
  if (!/^[a-z0-9][a-z0-9-]{0,11}$/.test(id ?? "")) refuse("Task id: 1-12 of a-z 0-9 -.");
  const { title, role } = values;
  if (!title || !role) refuse("Pass --title and --role.");
  const runner = {};
  setRunner(runner, values);
  const spec = values["spec-file"] ? fs.readFileSync(values["spec-file"], "utf8") : values.spec ?? refuse("Pass --spec or --spec-file.");
  mutate(project, (s) => {
    if (s.tasks.some((t) => t.id === id)) refuse(`Task "${id}" exists.`);
    const after = values.after ?? [];
    checkAfter(s, id, after);
    const owner = chosenManager(s, values);
    if (owner !== LEAD) { runner.manager = owner; delete managerRef(s, owner).summary; }
    if (values.repo) { homeOf(s, values.repo); runner.repo = values.repo; }
    s.tasks.push({ id, title, ...runner, spec, after, status: "queued", rounds: 0, terminal: null, reviewer: null, reviewed: null, notes: null, since: Date.now() });
    s.status = "active";
  });
  say(`Queued ${id}.`);
};

commands.start = ({ values, positionals: [id], rework }) => {
  const project = currentProject(values.project), state = load(project), task = taskOf(state, id);
  const live = liveTerminals();
  // A cut-off task starts again from here: the same runner is told to go on, another takes over its files.
  const cut = rework || task.launching ? null : cutOff(project, task, "terminal", live);
  if (!(task.status === "working" && (cut || !live.has(task.terminal)))) expectStatus(task, "queued", "stopped");
  const waiting = task.after.filter((dep) => taskOf(state, dep).status !== "done");
  if (waiting.length) refuse(`${id} waits for ${waiting.join(", ")}.`);
  const runner = { role: task.role, model: task.model, effort: task.effort };
  const role = setRunner(runner, values);
  needRoom(role.cli, { values, command: ["start", id], flags: RUNNER, cant: `${id} can't start there`, line: rework ? undefined : stopAt,
    swap: (name) => `${SELF} start ${id} --role ${name}${projectFlag(values)}` });
  const last = task.runs?.at(-1);
  if (cut && task.status === "working" && live.has(task.terminal) && last?.role === runner.role && last.model === role.model && last.effort === role.effort) {
    return resume(project, id, cut, values);
  }
  const dir = worktree(project, id);
  const at = homeOf(state, task.repo);
  if (!fs.existsSync(dir)) git(at.repo, "worktree", "add", "-q", dir, "-b", `factory/${id}`, at.main);
  const { terminal, outcome } = launch(project, id, "terminal", role, role.prompt, "working", {}, () => {
    if (!cut) return;
    if (live.has(task.terminal) && !cutOff(project, taskOf(load(project), id), "terminal")) refuse(`${id}'s worker is going again by itself. Nothing was stopped.`);
    fs.rmSync(path.join(dir, REPORT), { force: true });
  });
  mutate(project, (s) => {
    const t = taskOf(s, id), last = t.runs?.at(-1);
    setRunner(t, runner);
    // Who has worked on the task, by the model's real name: the role's default can change later.
    if (last?.role !== t.role || last.model !== role.model || last.effort !== role.effort) {
      if (cut && last) last.cut = true;
      (t.runs ??= []).push({ role: t.role, model: role.model, effort: role.effort, at: Date.now() });
    }
  });
  say(`${id} ${outcome} in ${terminal} (${role.model}, ${role.effort}).`);
};

// Commits the worker's changes and starts a reviewer on exactly that commit.
commands.submit = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project), state = load(project), task = taskOf(state, id);
  expectStatus(task, "working");
  const live = liveTerminals(), worker = live.get(task.terminal);
  const dir = worktree(project, id), reportFile = path.join(dir, REPORT);
  // A cut-off worker with a report has finished.
  const cut = fs.existsSync(reportFile) && cutOff(project, task, "terminal", live);
  if (worker && !RESTING.has(wordOf(worker)) && !cut) refuse(`${id}'s worker is ${wordOf(worker) ?? "starting"}. Submit once it stops.`);
  if (!fs.existsSync(reportFile)) refuse(`${id} has no ${REPORT}. Read its terminal: hc read ${task.terminal} --lines 60`);
  if (cut) {
    // It mustn't go on by itself in the folder under review.
    if (!cutOff(project, taskOf(load(project), id), "terminal")) refuse(`${id}'s worker is going again by itself. Submit once it stops.`);
    kill(task.terminal);
  }
  const report = fs.readFileSync(reportFile, "utf8");
  git(dir, "add", "-A");
  const markers = exec("git", ["-C", dir, "grep", "--cached", "-lE", "^(<<<<<<<|>>>>>>>) "]).out;
  if (markers) refuse(`Conflict markers left in: ${markers.replace(/\n/g, ", ")}`);
  const merging = exec("git", ["-C", dir, "rev-parse", "-q", "--verify", "MERGE_HEAD"]).code === 0;
  if (merging || exec("git", ["-C", dir, "diff", "--cached", "--quiet"]).code !== 0) git(dir, "commit", "-q", "-m", task.title);
  fs.writeFileSync(path.join(stateDir(project), `${id}.report.md`), report);
  const ahead = Number(git(dir, "rev-list", "--count", `${homeOf(state, task.repo).main}..HEAD`));
  if (!ahead) {
    finishTask(project, id, "No file changes.");
    return say(`${id} is done with no file changes. Its report:\n\n${report}`);
  }
  mutate(project, (s) => {
    const t = taskOf(s, id);
    Object.assign(t, { status: "submitted", reviewed: null, notes: null });
    if (cut) delete t.sessions.terminal; // that cut-off is dealt with
  });
  say(`Committed ${git(dir, "rev-parse", "--short", "HEAD")}. Report:\n\n${report}\n`);
  commands.review({ values, positionals: [id] });
};

commands.review = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project), state = load(project), task = taskOf(state, id);
  if (!(task.status === "review" && !liveTerminals().has(task.reviewer))) expectStatus(task, "submitted");
  needRoom(config.roles.reviewer.cli, { values, command: ["review", id], cant: `${id} can't be reviewed yet` });
  const head = git(worktree(project, id), "rev-parse", "HEAD");
  mutate(project, (s) => { taskOf(s, id).reviewing = head; });
  const report = fs.readFileSync(path.join(stateDir(project), `${id}.report.md`), "utf8");
  const { terminal, outcome } = launch(project, id, "reviewer", config.roles.reviewer, "reviewer", "review", { workerReport: report });
  say(`Review ${outcome} in ${terminal}.`);
};

commands.verdict = ({ values, positionals: [id, verdict] }) => {
  const project = currentProject(values.project), task = taskOf(load(project), id);
  expectStatus(task, "review");
  if (!["approve", "changes"].includes(verdict)) refuse("Verdict: approve or changes.");
  const notes = values.notes ?? refuse("Pass --notes.");
  const dir = worktree(project, id);
  if (git(dir, "rev-parse", "HEAD") !== task.reviewing) refuse("The branch moved during review.");
  const dirty = git(dir, "status", "--porcelain");
  if (dirty) refuse(`Reviews leave the worktree clean. Undo:\n${dirty}`);
  mutate(project, (s) => {
    const t = taskOf(s, id), run = t.runs?.at(-1) ?? t; // who did the work, not what the task is set to now
    (t.reviews ??= []).push({ at: Date.now(), verdict, notes, role: run.role, model: run.model ?? config.roles[run.role]?.model ?? null });
    Object.assign(t, verdict === "approve" ? { status: "approved", reviewed: task.reviewing, notes } : { status: "changes", rounds: task.rounds + 1, notes });
  });
  say(`${id}: ${verdict}.`);
};

commands.rework = ({ values, positionals: [id, ...words] }) => {
  const project = currentProject(values.project), state = load(project), task = taskOf(state, id);
  expectStatus(task, "changes", "approved");
  const message = words.join(" ") || task.notes;
  if (!message) refuse("Say what to change.");
  const staying = liveTerminals().has(task.terminal);
  roomToRework(task, staying, values, ["rework", id, ...(words.length ? [words.join(" ")] : [])]);
  fs.rmSync(path.join(worktree(project, id), REPORT), { force: true });
  kill(task.reviewer);
  const text = `Changes needed on ${id}:\n${message}\n\nFix them, rewrite ${REPORT}, then: hc send ${managerRef(state, task.manager).terminal} "${id} ready"`;
  if (staying) {
    must("hc", ["send", task.terminal, text]);
    mutate(project, (s) => Object.assign(taskOf(s, id), { status: "working", reviewer: null, reviewed: null, since: Date.now() }));
    return say(`Sent to ${task.terminal}.`);
  }
  mutate(project, (s) => { const t = taskOf(s, id); t.status = "stopped"; t.reviewer = null; t.reviewed = null; t.spec += `\n\n## Changes needed\n${message}`; });
  commands.start({ values, positionals: [id], rework: true });
};

// Brings main into a task's worktree. Conflicts stay as markers for its worker.
commands.sync = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project), state = load(project), { main } = homeOf(state, taskOf(state, id).repo);
  expectStatus(taskOf(state, id), "changes", "approved");
  roomToRework(taskOf(state, id), liveTerminals().has(taskOf(state, id).terminal), values, ["sync", id]); // before main is merged in
  const dir = worktree(project, id);
  const r = exec("git", ["-C", dir, "merge", "--no-edit", main]);
  const files = git(dir, "diff", "--name-only", "--diff-filter=U");
  if (r.code !== 0 && !files) refuse(r.err || r.out);
  commands.rework({ values, positionals: [id, files
    ? `${main} was merged into your worktree and conflicts. Resolve the markers in: ${files.replace(/\n/g, ", ")}. Git metadata is read-only for you; just edit the files.`
    : `${main} was merged into your worktree. Make sure your change still works with it, and run the checks.`] });
};

function finishTask(project, id, notes) {
  const state = load(project), task = taskOf(state, id);
  kill(task.terminal);
  kill(task.reviewer);
  const removed = exec("git", ["-C", homeOf(state, task.repo).repo, "worktree", "remove", worktree(project, id)]);
  mutate(project, (s) => Object.assign(taskOf(s, id), { status: "done", terminal: null, reviewer: null, notes: notes ?? task.notes, since: Date.now() }));
  if (removed.code !== 0) say(`Kept the worktree: ${removed.err}`);
}

// Merges and checks in a separate worktree, so main only ever moves to a commit that passed.
commands.merge = (args) => withLock(currentProject(args.values.project), () => merge(args), "merge.lock");
function merge({ values, positionals: [id] }) {
  const project = currentProject(values.project), state = load(project), task = taskOf(state, id);
  expectStatus(task, "approved");
  const branch = `factory/${id}`, { repo, main, check } = homeOf(state, task.repo);
  if (git(repo, "rev-parse", branch) !== task.reviewed) refuse(`${branch} changed after its review.`);
  if (git(repo, "branch", "--show-current") !== main) refuse(`${repo} isn't on ${main}.`);
  if (git(repo, "status", "--porcelain")) refuse(`${repo} has uncommitted changes.`);
  if (!check && !values["no-check"]) refuse(`Set the project's check first: ${SELF} check${task.repo ? ` --repo ${task.repo}` : ""} "<command>"`);
  const base = git(repo, "rev-parse", main), dir = worktree(project, task.repo ? `_merge-${task.repo}` : "_merge");
  if (!fs.existsSync(dir)) git(repo, "worktree", "add", "-q", "--detach", dir, base);
  exec("git", ["-C", dir, "merge", "--abort"]);
  git(dir, "checkout", "-q", "--force", "--detach", base);
  git(dir, "clean", "-fdq");
  const merged = exec("git", ["-C", dir, "merge", "--no-ff", "-m", `chore: merge ${id}`, task.reviewed]);
  if (merged.code !== 0) refuse(`${id} conflicts with ${main}. Run: ${SELF} sync ${id}`);
  if (check) {
    const r = exec("sh", ["-c", check], { cwd: dir, timeout: 540_000 });
    if (r.code !== 0) mutate(project, (s) => { const t = taskOf(s, id); t.failedChecks = (t.failedChecks ?? 0) + 1; });
    if (r.code !== 0) refuse(`The check failed on the merged result; ${main} is unchanged.\n${`${r.out}\n${r.err}`.slice(-4000)}`);
  }
  const head = git(dir, "rev-parse", "HEAD");
  if (git(repo, "rev-parse", main) !== base) refuse(`${main} moved during the merge. Try again.`);
  git(repo, "merge", "-q", "--ff-only", head);
  finishTask(project, id);
  say(`Merged ${id} into ${main} (${head.slice(0, 7)}).`);
}

commands.check = ({ values, positionals: [command] }) => {
  const project = currentProject(values.project);
  if (!command) return say(homeOf(load(project), values.repo).check ?? "none set");
  mutate(project, (s) => { if (values.repo) homeOf(s, values.repo).check = command; else s.check = command; });
  say(`Merges${values.repo ? ` into ${values.repo}` : ""} run: ${command}`);
};

// Another repository this project's tasks can work in, with its own branch and check.
commands.repo = ({ values, positionals: [id, dir] }) => {
  const project = currentProject(values.project);
  if (!id) return say((load(project).repos ?? []).map((r) => `${r.id}: ${r.repo} (${r.main}), check: ${r.check ?? "none set"}`).join("\n") || "none attached");
  if (!/^[a-z][a-z0-9-]{0,15}$/.test(id) || !dir) refuse(`Usage: ${SELF} repo <id> <folder> [--check "..."]`);
  const at = existingRepo(expand(dir));
  exclude(at.repo);
  mutate(project, (s) => {
    if (s.repos?.some((r) => r.id === id)) refuse(`${project} already has a repository "${id}".`);
    (s.repos ??= []).push({ id, ...at, check: values.check ?? null });
  });
  say(`Attached ${at.repo} on ${at.main}. Tasks for it: ${SELF} add <task> --repo ${id} ...`);
};

commands.stop = ({ values, positionals: ids }) => {
  const project = currentProject(values.project), state = load(project), me = caller(state); // a manager's --all is its own agents
  const chosen = values.all ? state.tasks.filter((t) => (t.terminal || t.reviewer) && (!me || ownerOf(t) === me)).map((t) => t.id) : ids;
  if (!chosen.length && !values.all) refuse("Which task?");
  for (const id of chosen) {
    const task = taskOf(state, id);
    kill(task.terminal);
    kill(task.reviewer);
    mutate(project, (s) => { const t = taskOf(s, id);
      Object.assign(t, { terminal: null, reviewer: null, launching: false, status: { working: "stopped", review: "submitted" }[t.status] ?? t.status }); });
  }
  say(`Stopped ${chosen.length}.`);
};

// Changes a task nobody is working on. A worker that is resting keeps its old instructions, so
// a change of runner or spec retires it and the next start or rework gets a fresh one.
commands.edit = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project);
  const spec = values["spec-file"] ? fs.readFileSync(values["spec-file"], "utf8") : values.spec;
  const after = values["no-after"] ? [] : values.after;
  const runner = [values.role, values.model, values.effort].some((v) => v !== undefined);
  if (!runner && [values.title, spec, after, values.manager].every((v) => v === undefined)) refuse("Change what? --title, --role, --model, --effort, --spec, --spec-file, --after, --no-after or --manager.");
  if ([values.title, spec].some((v) => v !== undefined && !v.trim())) refuse("A title or spec can't be empty.");
  const { task, retired } = mutate(project, (s) => {
    const task = taskOf(s, id);
    expectStatus(task, "queued", "stopped", "working", "submitted", "review", "changes", "approved");
    if (task.launching) refuse(`${id} is starting. Try again in a minute.`);
    if (agentOf(task) && liveTerminals().has(agentOf(task))) refuse(`An agent is on ${id}. Run: ${SELF} stop ${id}, then edit and start it again. Its files stay.`);
    if (after) {
      expectStatus(task, "queued", "stopped");
      checkAfter(s, id, after);
      task.after = after;
    }
    if (values.title !== undefined) task.title = values.title;
    const moved = values.manager !== undefined && values.manager !== ownerOf(task);
    if (moved) {
      delete managerRef(s, values.manager).summary;
      if (values.manager === LEAD) delete task.manager; else task.manager = values.manager;
    }
    if (runner) setRunner(task, values);
    let retired = null;
    if (runner || moved || spec !== undefined) { // a resting worker would report to its old manager
      retired = task.terminal;
      task.terminal = null;
      if (task.status === "working") task.status = "stopped";
    }
    if (spec !== undefined) {
      task.spec = spec;
      if (task.status === "approved") Object.assign(task, { status: "submitted", reviewed: null }); // approved against the old spec
    }
    return { task, retired };
  });
  kill(retired);
  say(`${id}: ${task.title} (${runnerText(task)}${task.after.length ? `, after ${task.after.join(", ")}` : ""}). Next: ${NEXT[task.status]?.(task) ?? `${SELF} status`}`);
};

// Off the board but kept: the record, its report, worktree and branch all stay.
commands.archive = ({ values, positionals: ids }) => {
  const project = currentProject(values.project);
  const { chosen, resting } = mutate(project, (s) => {
    const chosen = values.done ? s.tasks.filter((t) => t.status === "done" && !t.archived) : ids.map((id) => taskOf(s, id));
    if (!chosen.length && !values.done) refuse("Which task? Or --done for every finished one.");
    const live = liveTerminals(), names = new Set(chosen.map((t) => t.id)), resting = [];
    for (const task of chosen) {
      if (task.launching || (agentOf(task) && live.has(agentOf(task)))) refuse(`An agent is on ${task.id}. Run: ${SELF} stop ${task.id}`);
      if (task.status === "done") continue;
      const needed = s.tasks.filter((t) => !t.archived && t.status !== "done" && !names.has(t.id) && t.after.includes(task.id)).map((t) => t.id);
      if (needed.length) refuse(`${needed.join(", ")} still waits for ${task.id}. Archive that too, or change it: ${SELF} edit ${needed[0]} --no-after`);
    }
    for (const task of chosen) {
      resting.push(task.terminal, task.reviewer);
      Object.assign(task, { archived: task.archived ?? Date.now(), terminal: null, reviewer: null, status: { working: "stopped", review: "submitted" }[task.status] ?? task.status });
    }
    return { chosen, resting };
  });
  resting.forEach(kill);
  say(chosen.length ? `Archived ${chosen.map((t) => t.id).join(", ")}. Bring one back: ${SELF} unarchive <task>` : "Nothing to archive.");
};

commands.unarchive = ({ values, positionals: ids }) => {
  if (!ids.length) refuse("Which task?");
  mutate(currentProject(values.project), (s) => ids.forEach((id) => {
    const task = taskOf(s, id);
    if (!task.archived) refuse(`${id} isn't archived.`);
    delete task.archived;
    if (task.status !== "done") s.status = "active";
  }));
  say(`Back on the board: ${ids.join(", ")}.`);
};

// Deletes a task's record. Work it already has stays in its worktree and branch.
commands.drop = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project);
  mutate(project, (s) => {
    const task = taskOf(s, id);
    if (task.launching) refuse(`${id} is starting.`);
    if (!["queued", "stopped"].includes(task.status)) expectStatus(task, "queued", "stopped");
    const needed = s.tasks.filter((t) => t.status !== "done" && t.after.includes(id)).map((t) => t.id);
    if (needed.length) refuse(`Drop what waits for ${id} first: ${needed.join(", ")}.`);
    s.tasks = s.tasks.filter((t) => t !== task);
  });
  const dir = worktree(project, id);
  say(`Dropped ${id}.${fs.existsSync(dir) ? ` Its files stay in ${dir}.` : ""}`);
};

commands.limit = ({ values }) => {
  const project = currentProject(values.project);
  const n = (v) => (v === undefined ? undefined : /^[1-9]\d{0,3}$/.test(v) ? Number(v) : refuse(`Not a count: ${v}`));
  const [runs, workers] = [n(values.runs), n(values.workers)];
  const s = mutate(project, (s) => { s.maxRuns = runs ?? s.maxRuns; s.maxWorkers = workers ?? s.maxWorkers; return s; });
  say(`${s.maxWorkers} agents at once, ${s.runs} of ${s.maxRuns} launches used.`);
};

commands.ask = ({ values, positionals: words }) => {
  const text = words.join(" ") || refuse("Ask what?");
  const project = currentProject(values.project), jiyu = jiyuTerminal();
  const id = mutate(project, (s) => {
    const id = chosenManager(s, values), question = { text, at: Date.now(), ...(values.issue ? { issue: Number(values.issue) } : {}), ...(jiyu ? { with: "jiyu" } : {}) };
    if (values.issue && !s.handed?.some((x) => String(x.issue) === values.issue)) refuse(`Issue ${values.issue} isn't with ${project}.`);
    if ((id === LEAD ? s : managerRef(s, id)).question) refuse(`Your last question is still open, and a new one would replace it. Wait for the answer, or clear it with ${SELF} answer and ask both together.`);
    if (id === LEAD) s.question = question; else managerRef(s, id).question = question;
    if (!jiyu) chatted(s, id, "manager", text, question.at);
    return id;
  });
  const who = titleOf(managerRef(load(project), id)), which = `--project ${project}${id === LEAD ? "" : ` --manager ${id}`}`;
  const sent = jiyu && exec("hc", ["send", jiyu, `${project}'s ${who} asks:\n${text}\n\nSettle it: ${SELF} answer ${which} "..."\nOr pass it to the person: ${SELF} raise ${which} ["the question in your words"]`]).code === 0;
  if (jiyu && !sent) mutate(project, (s) => {
    const { question } = id === LEAD ? s : managerRef(s, id);
    delete question.with;
    chatted(s, id, "manager", text, question.at);
  });
  say(`${sent ? "Jiyu has it. Jiyu answers for the person where they have already decided, and passes the rest on to them." : "Shown on the board."} End your turn now; the answer arrives as your next message.`);
};

commands.answer = ({ values, positionals: words }) => {
  const project = currentProject(values.project), state = load(project), text = words.join(" "), id = chosenManager(state, values);
  if (text) must("hc", ["send", managerRef(state, id).terminal, `${isJiyu() ? "From Jiyu: " : ""}${text}`]);
  mutate(project, (s) => { if (id === LEAD) s.question = null; else managerRef(s, id).question = null; });
  say(text ? "Sent." : "Cleared.");
};

commands.finish = ({ values, positionals: words }) => {
  const project = currentProject(values.project), summary = words.join(" ") || refuse("Summarize what was built.");
  const me = chosenManager(load(project), values);
  if (me !== LEAD) {
    const lead = mutate(project, (s) => {
      const open = s.tasks.filter((t) => ownerOf(t) === me && !t.archived && t.status !== "done" && t.status !== "stopped");
      if (open.length) refuse(`Still open: ${open.map((t) => `${t.id} (${t.status})`).join(", ")}.`);
      Object.assign(managerRef(s, me), { summary, question: null });
      return s.manager.terminal;
    });
    if (liveTerminals().has(lead)) exec("hc", ["send", lead, `${titleOf(managerRef(load(project), me))} finished: ${summary}`]);
    return say("Reported to the lead.");
  }
  mutate(project, (s) => {
    const open = s.tasks.filter((t) => !t.archived && t.status !== "done" && t.status !== "stopped");
    if (open.length) refuse(`Still open: ${open.map((t) => `${t.id} (${t.status})`).join(", ")}.`);
    s.status = "finished"; s.summary = summary; s.question = null;
  });
  const jiyu = jiyuTerminal();
  if (jiyu && !isJiyu()) exec("hc", ["send", jiyu, `${project} is finished: ${summary}`]);
  say("Finished.");
};

const NEXT = {
  queued: (t) => `${SELF} start ${t.id}`, stopped: (t) => `${SELF} start ${t.id}`, submitted: (t) => `${SELF} review ${t.id}`,
  approved: (t) => `${SELF} merge ${t.id}`, changes: (t) => `${SELF} rework ${t.id}`,
};
function describe(state, live, archived = false) {
  const lines = [`${state.project}: ${state.status}, ${active(state, live).length}/${state.maxWorkers} agents working, ${state.runs}/${state.maxRuns} launches used. Check: ${state.check ?? "none set"}`];
  const me = caller(state), hired = state.managers ?? [];
  lines.push(limitsText());
  if (hired.length) for (const m of managersOf(state)) lines.push(`* ${titleOf(m)} (${m.id}${m.id === me ? ", you" : ""}${m.terminal ? ` ${m.terminal}` : ""}${live.has(m.terminal) ? "" : ", not running"}): ${m.duty ?? "leads, and has everything else"}${m.summary ? ` | finished: ${m.summary}` : ""}`);
  if (state.question) lines.push(`Waiting on ${state.question.with === "jiyu" ? "Jiyu" : "the person"}: ${state.question.text}`);
  for (const m of hired) if (m.question) lines.push(`${titleOf(m)} is waiting on ${m.question.with === "jiyu" ? "Jiyu" : "the person"}: ${m.question.text}`);
  for (const t of state.tasks) {
    if (t.archived) continue;
    const address = agentOf(t), word = wordOf(live.get(address));
    let next = NEXT[t.status]?.(t) ?? "";
    if (t.status === "queued" && t.after.some((d) => taskOf(state, d).status !== "done")) next = `waits for ${t.after.join(", ")}`;
    const cut = address && live.has(address) && !t.launching ? cutOff(state.project, t, slotOf(t), live) : null;
    if (address && !live.has(address)) next = `agent gone: ${SELF} ${t.status === "review" ? "review" : "start"} ${t.id}`;
    else if (cut) next = cutText(state.project, t, cut);
    else if (word === "blocked" || word === "error") next = `${word}: hc read ${address} --lines 60`;
    else if (t.status === "working" && RESTING.has(word)) next = `${SELF} submit ${t.id}`;
    else if (t.status === "review" && RESTING.has(word)) next = `no verdict yet: hc read ${address} --lines 60`;
    if (hired.length && me && ownerOf(t) !== me) next = `${titleOf(managerRef(state, t.manager))}'s task`; // not the caller's to move
    else if (hired.length && !me) next = [`${titleOf(managerRef(state, t.manager))}'s`, next].filter(Boolean).join(": ");
    lines.push(`- ${t.id} [${t.status}${address ? ` ${address} ${word ?? "starting"}` : ""}] ${t.title} (${runnerText(t)})${next ? ` -> ${next}` : ""}`);
    if (t.status === "changes" && t.notes) lines.push(`  ${t.notes.replace(/\n/g, "\n  ")}`);
  }
  if (me) lines.push(...owed(state, me));
  const shelved = state.tasks.filter((t) => t.archived);
  if (shelved.length) lines.push(archived ? `Archived:\n${shelved.map((t) => `- ${t.id} [${t.status}] ${t.title} (${runnerText(t)})`).join("\n")}` : `${shelved.length} archived: ${SELF} status --archived`);
  return lines.join("\n");
}

commands.status = ({ values }) => {
  if (!values.all && !values.project && isJiyu()) return commands.overview();
  if (values.all) return say(JSON.stringify(projects().map((p) => { const s = load(p); return { ...s, workspace: path.join(WORKSPACES, p), performance: performance(s) }; })));
  say(describe(load(currentProject(values.project)), liveTerminals(), values.archived));
};

// When the next limit reset lets one of this manager's tasks go on, or undefined.
function nextReset(state, me) {
  const live = liveTerminals(), all = readings(), times = [];
  for (const t of state.tasks) {
    if (t.archived || t.status === "done" || ownerOf(t) !== me) continue;
    if (live.has(agentOf(t))) {
      // A Claude agent is looked at twice: at the reset, and once it has had time to continue by itself.
      const cut = cutOff(state.project, t, slotOf(t), live);
      if (cut?.resets) times.push(cut.resets + MINUTE, ...(cut.auto ? [cut.resets + GRACE] : []));
      continue;
    }
    if (t.status === "approved" || (t.status === "queued" && t.after.some((d) => taskOf(state, d).status !== "done"))) continue;
    const reviewing = t.status === "submitted" || t.status === "review", starting = ["queued", "stopped", "working"].includes(t.status);
    const cli = (reviewing ? config.roles.reviewer : config.roles[t.role])?.cli;
    const held = Object.keys(WINDOWS).filter((w) => judge(all[cli]?.[w], starting ? stopAt(w) : 100) === "over");
    if (held.length) times.push(Math.max(...held.map((w) => all[cli][w].resets)) + MINUTE);
  }
  return times.filter((at) => at > Date.now()).sort((a, b) => a - b)[0];
}

// Blocks until an agent has news, so the manager's turn only ends when the person is needed.
commands.wait = ({ values }) => {
  const project = currentProject(values.project), state = load(project), me = chosenManager(state, values);
  if (values.reset) {
    const until = nextReset(state, me);
    if (until - MINUTE - Date.now() > LONGEST_WAIT) refuse(`The next reset that holds work back is ${clock(until - MINUTE)}, more than 6 hours away. Not waiting for it.`);
    say(until ? `Waiting until ${clock(until)}.` : "Nothing here is waiting for a reset.");
    // By the clock, in short steps, so a Mac that slept doesn't make it late.
    while (Date.now() < until) sleep(Math.min(30_000, until - Date.now()));
  } else if (active(state, liveTerminals()).some((t) => ownerOf(t) === me)) {
    const r = exec("hc", ["wait", "--children", "any", "--timeout", "540", managerRef(state, me).terminal]);
    if (r.code !== 0) say(r.err || r.out);
  } else say("No agent is working.");
  commands.status({ values });
};

const HELP = `factory: a manager agent per project, with workers under it

  new <name> --brief "..."        make ~/Code/<name> and start its manager
  adopt <repo> --brief "..." | --brief-file f [--path <folder>]
                                  put an existing ~/Code/<repo>, or the repo in <folder>, under a manager, as it is
  repo [<id> <folder> [--check c]]
                                  attach another repository for tasks to work in, or list them
  jiyu                            go to Jiyu, who oversees every factory, or start it
  overview                        every factory: managers, open work, questions
  tell --project p <text>         message a manager
  open [name]                     go to a project's manager, or restart it
  move <name> <repo> [--base c]   move a project into an existing ~/Code/<repo>: commits, worktrees, tasks, manager.
                                  Stops its agents. --base: the repo's commit the project was copied from
  status [--archived | --all]     every task and its next step (--all: JSON for every project)
  stop <task>... | --all          stop agents; their files stay
  edit <task> [--role r] [--model m] [--effort e] [--title t] [--spec s | --spec-file f] [--after task... | --no-after]
                                  change a task no agent is on. A new role resets model and effort
  archive <task>... | --done      take tasks off the board and keep them (--done: every finished one)
  unarchive <task>...             put them back
  hire <id> --title "..." --duty "..."
                                  another manager, for one area of the project. edit <task> --manager <id> hands it a task
  retire <id>                     end a hired manager; the lead gets its tasks
  title <job title>               rename a manager
  logo <file> | --none            the project's picture: svg, png, jpg or webp
  sector <name> --project p       the group it is under in the sidebar; new and adopt take --sector
  drop <task>                     delete a queued or stopped task's record; its files stay
  limit [--runs n] [--workers n]  launches allowed, agents at once
  limits                          what is used of the Claude and Codex plans, and where new work stops
  answer <text>                   answer a manager's question

Used by the manager
  add <task> --title t --role r --spec s | --spec-file f [--model m] [--effort e] [--after task]... [--repo id]
  start <task> [--role r] [--model m] [--effort e]
                                  give it a worktree and an agent
                                  start, review and rework refuse when a plan is at its line; --anyway goes ahead
                                  on a task a usage limit cut off: the same runner continues where it was,
                                  another one takes over its files
  wait [--reset]                  until an agent has news; --reset: until the next limit reset that holds work back
  submit <task>                   commit its work and start a review
  review <task>                   start the review again
  rework <task> [text]            send it back (default: the reviewer's notes)
  sync <task>                     bring main into its worktree
  check ["command"] [--repo id]   what must pass before a merge
  merge <task>                    merge an approved task
  chat <text>                     write to the person, on Home: an answer to what they wrote, not a report
  ask <question> [--issue n]      ask Jiyu, or the person when Jiyu isn't running
  finish <summary>                the project is complete
  report win|setback|blocker <text> [--next <text>] [--issue n]
                                  tell Jiyu and the person, in your own words
  take <n>                        start work Jiyu handed over
  measure [set "..." "..."] | <n> <result>
                                  what shows the product works, and where it stands
  performance                     first reviews passed, by role, and why work was sent back
  learn --weakness w --evidence e --change c | <n> --result r
                                  a weakness and what you change; later, whether it helped
  lessons                         what other factories learned
Used by Jiyu
  chat --project p [--manager id] <text>
                                  the person writes to a manager, on Home
  approval <terminal>             the command an agent waits to have allowed, as JSON
  allow|deny <terminal> <key>     the person's answer to it
  raise --project p [text]        pass a manager's question to the person
  home                            what the dashboard beside Jiyu holds, as JSON
  home brief <text> | --none      the briefing: a few lines of Markdown
  home issue <text> [--due "2027-01-31 09:00"]
                                  open an issue
  home propose <n> <text> [--project p]
                                  your thoughts and plan, for the person to accept or reject
  home reply <n> <text> [--needs | --ready]
                                  write in it; --needs: it can't go on without the person;
                                  --ready: finished, for them to try and press Done
  home take <n>                   pick up an issue from your inbox: what is new in it, and what to do.
                                  Home shows you on it until you answer; take it again to show you went on
  home accept <n>, home reject <n>, home done <n>
                                  only when the person said so
  home hand <n> --project p <text>
                                  give an accepted issue to a factory
  home hold <n>, home resume <n>  pause an accepted issue; only when the person said so
  home urgent <n>                 mark it urgent, or not any more
  home yours <n>                  the person does it
  home complete <n> <summary>, home archive <n>
                                  finished, and put away
  who [--json] [--all]            tree or JSON; --all adds done/archived tasks not running
  who <terminal>                  what the person calls it, and what it is on, as JSON
  heard <terminal>                whether its last turn answered the person or an agent
  home sections <id>...           which sections show, in order: ${Object.keys(SECTIONS).join(" ")}
  home title <id> <text> | --none rename a section
  home seen                       the person has caught up
  lessons add <text> [--project p] | drop <n>
                                  what every factory should know
Used by reviewers
  verdict <task> approve|changes --notes "..."

new and adopt take --title "..." for the manager's job title.
Every command but new, adopt, open, move: [--project name] outside the project's folders.
Commands act as the manager whose terminal they run in, else as the lead: [--manager id].
Models, limits and prompts: ${HERE}`;

function main([command, ...argv]) {
  if (!command || ["help", "--help", "-h"].includes(command)) return say(HELP);
  if (!Object.hasOwn(commands, command)) refuse(`No command "${command}". See: ${SELF} --help`);
  const text = { type: "string" }, flag = { type: "boolean" };
  const args = parseArgs({ args: argv, allowPositionals: true, options: {
    project: text, base: text, brief: text, "brief-file": text, title: text, role: text, spec: text, "spec-file": text, after: { type: "string", multiple: true },
    notes: text, runs: text, workers: text, model: text, effort: text, manager: text, duty: text, repo: text, path: text, check: text, due: text, next: text, issue: text, sector: text, needs: flag, ready: flag, weakness: text, evidence: text, change: text, result: text, now: flag, anyway: flag, reset: flag, none: flag, "no-after": flag, done: flag, archived: flag, all: flag, background: flag, "no-open": flag, "no-check": flag, json: flag } });
  logCaller(command, args);
  commands[command](args);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try { main(process.argv.slice(2)); }
  catch (e) {
    if (!(e instanceof Refusal) && !e.code?.startsWith?.("ERR_PARSE_ARGS")) throw e;
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  }
}
