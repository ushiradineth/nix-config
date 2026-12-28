#!/usr/bin/env node
// factory: one manager agent per project, workers in git worktrees, all in Herdr terminals.
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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
const REPORT = ".factory-report.md";
const SELF = "factory";

class Refusal extends Error {}
const refuse = (message) => { throw new Refusal(message); };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const say = (text) => process.stdout.write(`${text}\n`);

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
function withLock(project, fn) {
  const lock = path.join(stateDir(project), "lock");
  for (let tries = 0; ; tries++) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: "wx" }); break; }
    catch (e) {
      if (e.code !== "EEXIST") throw e;
      let pid = 0;
      try { pid = Number(fs.readFileSync(lock, "utf8")); } catch {}
      let alive = true;
      if (pid) try { process.kill(pid, 0); } catch { alive = false; }
      if (!alive) { fs.rmSync(lock, { force: true }); continue; }
      if (tries > 200) refuse(`${project} is locked by process ${pid}.`);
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
const worktree = (project, id) => path.join(WORKSPACES, project, id);

// ---- terminals

const hcJson = (command, ...args) => JSON.parse(must("hc", [command, "--json", ...args]));
const liveTerminals = () => new Map(hcJson("ls").terminals.map((t) => [t.address, t]));
const wordOf = (t) => (typeof t?.status === "string" ? t.status : t?.status?.state) ?? null;
const RESTING = new Set(["done", "idle"]);
const kill = (terminal) => { if (terminal) { exec("hc", ["kill", terminal]); exec("hc", ["rm", terminal]); } };

// Each task has at most one agent that can be running: its reviewer in review, else its worker.
const agentOf = (task) => (task.status === "review" ? task.reviewer : task.status === "working" ? task.terminal : null);
const active = (state, live) => state.tasks.filter((t) => {
  if (t.launching) return true;
  const terminal = live.get(agentOf(t));
  return terminal && !RESTING.has(wordOf(terminal));
});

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
  return JSON.stringify({ permissions: {
    allow: ["Bash(factory *)", "Bash(hc read *)", "Bash(hc send *)", "Bash(hc get *)", "Bash(hc ls *)"],
    ask: ["Bash(git push *)", "Bash(gh *)", "Bash(npm publish *)", "Bash(pnpm publish *)", "Bash(vercel *)", "Bash(wrangler *)"],
    additionalDirectories: [path.join(WORKSPACES, project), stateDir(project)],
    ...extra,
  } });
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
const runnerText = (task) => [task.role, task.model, task.effort].filter(Boolean).join(" ");

function agentArgv(role, project, prompt) {
  if (role.cli === "claude") return ["claude", "--model", role.model, "--effort", role.effort, "--permission-mode", "auto",
    "--settings", claudeSettings(project), prompt];
  if (role.cli === "codex") return ["codex", "--no-daemon", "-m", role.model, "-s", "workspace-write", "-a", "never",
    "-c", `model_reasoning_effort="${role.effort}"`, "-c", "sandbox_workspace_write.network_access=true", prompt];
  return refuse(`Unknown cli "${role.cli}" in config.json.`);
}
const fill = (name, values) => fs.readFileSync(path.join(HERE, "prompts", `${name}.md`), "utf8")
  .replace(/\{\{(\w+)\}\}/g, (_, key) => values[key] ?? refuse(`Prompt ${name}.md wants {{${key}}}.`));

// Reserves a slot and a run, starts the agent, then records it. Undone if it doesn't start.
function launch(project, id, field, role, promptName, nextStatus, extra = {}) {
  let before;
  const state = mutate(project, (s) => {
    const task = taskOf(s, id), live = liveTerminals();
    if (!live.has(s.manager.terminal)) refuse(`${project}'s manager isn't running. Run: ${SELF} open ${project}`);
    const busy = active(s, live).filter((t) => t.id !== id);
    if (busy.length >= s.maxWorkers) refuse(`${s.maxWorkers} agents are already working (${busy.map((t) => t.id).join(", ")}). Wait for one.`);
    if (s.runs >= s.maxRuns) refuse(`This project has used its ${s.maxRuns} agent launches. Ask the person before raising it: ${SELF} limit --runs <n>`);
    before = task.status;
    task.launching = true;
    s.runs++;
    return s;
  });
  const task = taskOf(state, id), cwd = worktree(project, id);
  const name = `${project}-${id}${field === "reviewer" ? "-r" : ""}`;
  let terminal;
  try {
    kill(task[field]);
    const prompt = fill(promptName, { project, id, title: task.title, spec: task.spec, manager: state.manager.terminal,
      report: REPORT, base: state.main, check: state.check ?? "none set", ...extra });
    terminal = hcJson("run", "--bg", "--no-notify", "--name", name, "--parent", state.manager.terminal, "--cwd", cwd,
      "--label", `factory.project=${project}`, "--label", `factory.task=${id}`, "--", ...agentArgv(role, project, prompt)).address;
    const outcome = settle(terminal, state.repo);
    mutate(project, (s) => Object.assign(taskOf(s, id), { launching: false, status: nextStatus, [field]: terminal, since: Date.now() }));
    return { terminal, outcome };
  } catch (e) {
    kill(terminal);
    mutate(project, (s) => { Object.assign(taskOf(s, id), { launching: false, status: before }); s.runs--; });
    throw e;
  }
}

// ---- commands

const commands = {};

commands.new = ({ values, positionals: [name] }) => {
  if (!/^[a-z][a-z0-9-]{0,15}$/.test(name ?? "")) refuse("Name: 1-16 of a-z 0-9 -, starting with a letter.");
  const brief = values.brief ?? refuse("Pass --brief \"what to build\".");
  const repo = path.join(PROJECTS, name);
  if (fs.existsSync(repo)) refuse(`${repo} already exists.`);
  if (fs.existsSync(stateFile(name)) || fs.existsSync(path.join(WORKSPACES, name))) refuse(`"${name}" is taken.`);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "BRIEF.md"), `# ${name}\n\n${brief}\n`);
  git(repo, "add", "BRIEF.md");
  git(repo, "commit", "-q", "-m", "docs: add project brief");
  fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), `\n${REPORT}\n`);
  fs.mkdirSync(path.join(WORKSPACES, name), { recursive: true });
  fs.mkdirSync(stateDir(name), { recursive: true });
  save({ project: name, repo: fs.realpathSync(repo), main: "main", brief, status: "active", check: null, question: null, summary: null,
    maxWorkers: config.maxWorkers, maxRuns: config.maxRuns, runs: 0, tasks: [], created: Date.now(), updated: Date.now(),
    manager: { terminal: null, space: null, session: randomUUID(), started: false } });
  say(`Created ${repo}`);
  if (!values["no-open"]) commands.open({ values, positionals: [name] });
};

// A Herdr space: the manager's terminal, with the board beside it.
commands.open = ({ values, positionals: [name] }) => {
  const project = currentProject(name), state = load(project);
  if (liveTerminals().has(state.manager.terminal)) {
    must("herdr-app", ["do", "pane.focus", "--terminal", state.manager.terminal]);
    return say(`${project}'s manager is already running in ${state.manager.terminal}.`);
  }
  const made = JSON.parse(must("herdr-app", ["do", "space.new", JSON.stringify({ name: project, folder: state.repo,
    argv: [path.join(homedir(), ".local/bin/factory"), "manager", project], focus: !values.background })]));
  if (!made.terminal) refuse(`Herdr didn't start the manager: ${JSON.stringify(made)}`);
  mutate(project, (s) => { s.manager.terminal = made.terminal; s.manager.space = made.space; });
  const outcome = settle(made.terminal, state.repo);
  const { spaces } = JSON.parse(must("herdr-app", ["ls"]));
  const space = spaces.find((s) => s.id === made.space);
  // The last manager's space stays behind with only its board in it.
  const old = spaces.find((s) => s.id === state.manager.space);
  if (old && !old.tabs.some((t) => t.terminals.length)) must("herdr-app", ["do", "space.close", "--id", old.id, "--confirmed", "true"]);
  const pane = space?.tabs.flatMap((t) => t.terminals).find((t) => t.terminal === made.terminal)?.pane;
  if (pane) must("herdr-app", ["do", "pane.split", JSON.stringify({ direction: "right", pane, mod: "factory-board", props: { project } })]);
  say(`Manager ${outcome} in ${made.terminal}.`);
};

// ---- move: a project's commits, worktrees, tasks and manager session go into another repo

const sessionDir = (repo) => path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude"), "projects", repo.replace(/[^a-zA-Z0-9]/g, "-"));
const ownTerminals = (state) => [state.manager.terminal, ...state.tasks.flatMap((t) => [t.terminal, t.reviewer])].filter(Boolean);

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

  kill(state.manager.terminal);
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

    const { session } = now.manager, oldSession = sessionDir(source), newSession = sessionDir(repo);
    const resumable = fs.existsSync(path.join(oldSession, `${session}.jsonl`));
    if (resumable) for (const file of [`${session}.jsonl`, session]) {
      if (fs.existsSync(path.join(oldSession, file))) fs.cpSync(path.join(oldSession, file), path.join(newSession, file), { recursive: true });
    }

    fs.cpSync(stateDir(from), stateDir(to), { recursive: true, filter: (f) => !["lock", "state.json"].includes(path.basename(f)) });
    save({ ...now, project: to, repo, main, updated: Date.now(),
      manager: { ...now.manager, terminal: null, started: now.manager.started && resumable,
        notice: `The person moved this project from "${from}" to "${to}". The repository is now ${repo} (branch \`${main}\`), which was ${to}'s own repo and now has the history of both. Worktrees are in ${newTrees}, with their uncommitted files. ${source} is an old copy: don't use it. All agents were stopped, so start the stopped tasks again. Earlier messages, task specs and docs may still name the old paths.` } });
    fs.rmSync(stateDir(from), { recursive: true });
  });
  say(`Moved ${from} into ${repo}. ${source} is untouched; delete it when you no longer want it.`);
  if (!values["no-open"]) commands.open({ values, positionals: [to] });
};

// What the manager's terminal runs. Resumes the same Claude session after the first start.
commands.manager = ({ positionals: [project] }) => {
  const state = load(project), role = config.roles.manager;
  const terminal = process.env.HC_TERMINAL_ID ?? refuse("Run this from a Herdr terminal.");
  mutate(project, (s) => { s.manager.terminal = terminal; s.manager.started = true; delete s.manager.notice; });
  const notice = state.manager.notice ? `${state.manager.notice}\n\n` : "";
  const start = state.manager.started
    ? ["--resume", state.manager.session, `${notice}Your terminal restarted. Run \`${SELF} status\` and continue.`]
    : ["--session-id", state.manager.session, `${notice}Build this project.\n\n${state.brief}`];
  const system = fill("manager", { project, repo: state.repo, workspaces: path.join(WORKSPACES, project),
    roles: Object.entries(config.roles).filter(([k]) => !["manager", "reviewer"].includes(k)).map(([k, r]) => `- \`${k}\` (${r.model}): ${r.use}`).join("\n") });
  const r = spawnSync("claude", ["--model", role.model, "--effort", role.effort, "--permission-mode", "auto",
    "--settings", claudeSettings(project), "--append-system-prompt", system, ...start],
  { stdio: "inherit", cwd: state.repo, env: { ...process.env, FACTORY_PROJECT: project } });
  process.exitCode = r.status ?? 1;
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
    s.tasks.push({ id, title, ...runner, spec, after, status: "queued", rounds: 0, terminal: null, reviewer: null, reviewed: null, notes: null, since: Date.now() });
    s.status = "active";
  });
  say(`Queued ${id}.`);
};

commands.start = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project), state = load(project), task = taskOf(state, id);
  const live = liveTerminals();
  if (!(task.status === "working" && !live.has(task.terminal))) expectStatus(task, "queued", "stopped");
  const waiting = task.after.filter((dep) => taskOf(state, dep).status !== "done");
  if (waiting.length) refuse(`${id} waits for ${waiting.join(", ")}.`);
  const runner = { role: task.role, model: task.model, effort: task.effort };
  const role = setRunner(runner, values);
  const dir = worktree(project, id);
  if (!fs.existsSync(dir)) git(state.repo, "worktree", "add", "-q", dir, "-b", `factory/${id}`, state.main);
  const { terminal, outcome } = launch(project, id, "terminal", role, role.prompt, "working");
  mutate(project, (s) => { setRunner(taskOf(s, id), runner); });
  say(`${id} ${outcome} in ${terminal} (${role.model}, ${role.effort}).`);
};

// Commits the worker's changes and starts a reviewer on exactly that commit.
commands.submit = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project), state = load(project), task = taskOf(state, id);
  expectStatus(task, "working");
  const worker = liveTerminals().get(task.terminal);
  if (worker && !RESTING.has(wordOf(worker))) refuse(`${id}'s worker is ${wordOf(worker) ?? "starting"}. Submit once it stops.`);
  const dir = worktree(project, id), reportFile = path.join(dir, REPORT);
  if (!fs.existsSync(reportFile)) refuse(`${id} has no ${REPORT}. Read its terminal: hc read ${task.terminal} --lines 60`);
  const report = fs.readFileSync(reportFile, "utf8");
  git(dir, "add", "-A");
  const markers = exec("git", ["-C", dir, "grep", "--cached", "-lE", "^(<<<<<<<|>>>>>>>) "]).out;
  if (markers) refuse(`Conflict markers left in: ${markers.replace(/\n/g, ", ")}`);
  const merging = exec("git", ["-C", dir, "rev-parse", "-q", "--verify", "MERGE_HEAD"]).code === 0;
  if (merging || exec("git", ["-C", dir, "diff", "--cached", "--quiet"]).code !== 0) git(dir, "commit", "-q", "-m", task.title);
  fs.writeFileSync(path.join(stateDir(project), `${id}.report.md`), report);
  const ahead = Number(git(dir, "rev-list", "--count", `${state.main}..HEAD`));
  if (!ahead) {
    finishTask(project, id, "No file changes.");
    return say(`${id} is done with no file changes. Its report:\n\n${report}`);
  }
  mutate(project, (s) => Object.assign(taskOf(s, id), { status: "submitted", reviewed: null, notes: null }));
  say(`Committed ${git(dir, "rev-parse", "--short", "HEAD")}. Report:\n\n${report}\n`);
  commands.review({ values, positionals: [id] });
};

commands.review = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project), state = load(project), task = taskOf(state, id);
  if (!(task.status === "review" && !liveTerminals().has(task.reviewer))) expectStatus(task, "submitted");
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
  mutate(project, (s) => Object.assign(taskOf(s, id), verdict === "approve"
    ? { status: "approved", reviewed: task.reviewing, notes }
    : { status: "changes", rounds: task.rounds + 1, notes }));
  say(`${id}: ${verdict}.`);
};

commands.rework = ({ values, positionals: [id, ...words] }) => {
  const project = currentProject(values.project), state = load(project), task = taskOf(state, id);
  expectStatus(task, "changes", "approved");
  const message = words.join(" ") || task.notes;
  if (!message) refuse("Say what to change.");
  fs.rmSync(path.join(worktree(project, id), REPORT), { force: true });
  kill(task.reviewer);
  const text = `Changes needed on ${id}:\n${message}\n\nFix them, rewrite ${REPORT}, then: hc send ${state.manager.terminal} "${id} ready"`;
  if (liveTerminals().has(task.terminal)) {
    must("hc", ["send", task.terminal, text]);
    mutate(project, (s) => Object.assign(taskOf(s, id), { status: "working", reviewer: null, reviewed: null, since: Date.now() }));
    return say(`Sent to ${task.terminal}.`);
  }
  mutate(project, (s) => { const t = taskOf(s, id); t.status = "stopped"; t.reviewer = null; t.reviewed = null; t.spec += `\n\n## Changes needed\n${message}`; });
  commands.start({ values, positionals: [id] });
};

// Brings main into a task's worktree. Conflicts stay as markers for its worker.
commands.sync = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project), state = load(project);
  expectStatus(taskOf(state, id), "changes", "approved");
  const dir = worktree(project, id);
  const r = exec("git", ["-C", dir, "merge", "--no-edit", state.main]);
  const files = git(dir, "diff", "--name-only", "--diff-filter=U");
  if (r.code !== 0 && !files) refuse(r.err || r.out);
  commands.rework({ values, positionals: [id, files
    ? `${state.main} was merged into your worktree and conflicts. Resolve the markers in: ${files.replace(/\n/g, ", ")}. Git metadata is read-only for you; just edit the files.`
    : `${state.main} was merged into your worktree. Make sure your change still works with it, and run the checks.`] });
};

function finishTask(project, id, notes) {
  const state = load(project), task = taskOf(state, id);
  kill(task.terminal);
  kill(task.reviewer);
  const removed = exec("git", ["-C", state.repo, "worktree", "remove", worktree(project, id)]);
  mutate(project, (s) => Object.assign(taskOf(s, id), { status: "done", terminal: null, reviewer: null, notes: notes ?? task.notes, since: Date.now() }));
  if (removed.code !== 0) say(`Kept the worktree: ${removed.err}`);
}

// Merges and checks in a separate worktree, so main only ever moves to a commit that passed.
commands.merge = ({ values, positionals: [id] }) => {
  const project = currentProject(values.project), state = load(project), task = taskOf(state, id);
  expectStatus(task, "approved");
  const branch = `factory/${id}`, repo = state.repo;
  if (git(repo, "rev-parse", branch) !== task.reviewed) refuse(`${branch} changed after its review.`);
  if (git(repo, "branch", "--show-current") !== state.main) refuse(`${repo} isn't on ${state.main}.`);
  if (git(repo, "status", "--porcelain")) refuse(`${repo} has uncommitted changes.`);
  if (!state.check && !values["no-check"]) refuse(`Set the project's check first: ${SELF} check "<command>"`);
  const base = git(repo, "rev-parse", state.main), dir = worktree(project, "_merge");
  if (!fs.existsSync(dir)) git(repo, "worktree", "add", "-q", "--detach", dir, base);
  exec("git", ["-C", dir, "merge", "--abort"]);
  git(dir, "checkout", "-q", "--force", "--detach", base);
  git(dir, "clean", "-fdq");
  const merged = exec("git", ["-C", dir, "merge", "--no-ff", "-m", `chore: merge ${id}`, task.reviewed]);
  if (merged.code !== 0) refuse(`${id} conflicts with ${state.main}. Run: ${SELF} sync ${id}`);
  if (state.check) {
    const r = exec("sh", ["-c", state.check], { cwd: dir, timeout: 540_000 });
    if (r.code !== 0) refuse(`The check failed on the merged result; ${state.main} is unchanged.\n${`${r.out}\n${r.err}`.slice(-4000)}`);
  }
  const head = git(dir, "rev-parse", "HEAD");
  if (git(repo, "rev-parse", state.main) !== base) refuse(`${state.main} moved during the merge. Try again.`);
  git(repo, "merge", "-q", "--ff-only", head);
  finishTask(project, id);
  say(`Merged ${id} into ${state.main} (${head.slice(0, 7)}).`);
};

commands.check = ({ values, positionals: [command] }) => {
  const project = currentProject(values.project);
  if (!command) return say(load(project).check ?? "none set");
  mutate(project, (s) => { s.check = command; });
  say(`Merges run: ${command}`);
};

commands.stop = ({ values, positionals: ids }) => {
  const project = currentProject(values.project), state = load(project);
  const chosen = values.all ? state.tasks.filter((t) => t.terminal || t.reviewer).map((t) => t.id) : ids;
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
  if (!runner && [values.title, spec, after].every((v) => v === undefined)) refuse("Change what? --title, --role, --model, --effort, --spec, --spec-file, --after or --no-after.");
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
    if (runner) setRunner(task, values);
    let retired = null;
    if (runner || spec !== undefined) {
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
  mutate(currentProject(values.project), (s) => { s.question = { text, at: Date.now() }; });
  say("Shown on the board. End your turn now; the answer arrives as your next message.");
};

commands.answer = ({ values, positionals: words }) => {
  const project = currentProject(values.project), state = load(project), text = words.join(" ");
  if (text) must("hc", ["send", state.manager.terminal, text]);
  mutate(project, (s) => { s.question = null; });
  say(text ? "Sent." : "Cleared.");
};

commands.finish = ({ values, positionals: words }) => {
  const project = currentProject(values.project), summary = words.join(" ") || refuse("Summarize what was built.");
  mutate(project, (s) => {
    const open = s.tasks.filter((t) => !t.archived && t.status !== "done" && t.status !== "stopped");
    if (open.length) refuse(`Still open: ${open.map((t) => `${t.id} (${t.status})`).join(", ")}.`);
    s.status = "finished"; s.summary = summary; s.question = null;
  });
  say("Finished.");
};

const NEXT = {
  queued: (t) => `${SELF} start ${t.id}`, stopped: (t) => `${SELF} start ${t.id}`, submitted: (t) => `${SELF} review ${t.id}`,
  approved: (t) => `${SELF} merge ${t.id}`, changes: (t) => `${SELF} rework ${t.id}`,
};
function describe(state, live, archived = false) {
  const lines = [`${state.project}: ${state.status}, ${active(state, live).length}/${state.maxWorkers} agents working, ${state.runs}/${state.maxRuns} launches used. Check: ${state.check ?? "none set"}`];
  if (state.question) lines.push(`Waiting on the person: ${state.question.text}`);
  for (const t of state.tasks) {
    if (t.archived) continue;
    const address = agentOf(t), word = wordOf(live.get(address));
    let next = NEXT[t.status]?.(t) ?? "";
    if (t.status === "queued" && t.after.some((d) => taskOf(state, d).status !== "done")) next = `waits for ${t.after.join(", ")}`;
    if (address && !live.has(address)) next = `agent gone: ${SELF} ${t.status === "review" ? "review" : "start"} ${t.id}`;
    else if (word === "blocked" || word === "error") next = `${word}: hc read ${address} --lines 60`;
    else if (t.status === "working" && RESTING.has(word)) next = `${SELF} submit ${t.id}`;
    else if (t.status === "review" && RESTING.has(word)) next = `no verdict yet: hc read ${address} --lines 60`;
    lines.push(`- ${t.id} [${t.status}${address ? ` ${address} ${word ?? "starting"}` : ""}] ${t.title} (${runnerText(t)})${next ? ` -> ${next}` : ""}`);
    if (t.status === "changes" && t.notes) lines.push(`  ${t.notes.replace(/\n/g, "\n  ")}`);
  }
  const shelved = state.tasks.filter((t) => t.archived);
  if (shelved.length) lines.push(archived ? `Archived:\n${shelved.map((t) => `- ${t.id} [${t.status}] ${t.title} (${runnerText(t)})`).join("\n")}` : `${shelved.length} archived: ${SELF} status --archived`);
  return lines.join("\n");
}

commands.status = ({ values }) => {
  if (values.all) return say(JSON.stringify(projects().map((p) => ({ ...load(p), workspace: path.join(WORKSPACES, p) }))));
  say(describe(load(currentProject(values.project)), liveTerminals(), values.archived));
};

// Blocks until an agent has news, so the manager's turn only ends when the person is needed.
commands.wait = ({ values }) => {
  const project = currentProject(values.project), state = load(project);
  if (active(state, liveTerminals()).length) {
    const r = exec("hc", ["wait", "--children", "any", "--timeout", "540", state.manager.terminal]);
    if (r.code !== 0) say(r.err || r.out);
  } else say("No agent is working.");
  commands.status({ values });
};

const HELP = `factory: a manager agent per project, with workers under it

  new <name> --brief "..."        make ~/Code/<name> and start its manager
  open [name]                     go to a project's manager, or restart it
  move <name> <repo> [--base c]   move a project into an existing ~/Code/<repo>: commits, worktrees, tasks, manager.
                                  Stops its agents. --base: the repo's commit the project was copied from
  status [--archived | --all]     every task and its next step (--all: JSON for every project)
  stop <task>... | --all          stop agents; their files stay
  edit <task> [--role r] [--model m] [--effort e] [--title t] [--spec s | --spec-file f] [--after task... | --no-after]
                                  change a task no agent is on. A new role resets model and effort
  archive <task>... | --done      take tasks off the board and keep them (--done: every finished one)
  unarchive <task>...             put them back
  drop <task>                     delete a queued or stopped task's record; its files stay
  limit [--runs n] [--workers n]  launches allowed, agents at once
  answer <text>                   answer the manager's question

Used by the manager
  add <task> --title t --role r --spec s | --spec-file f [--model m] [--effort e] [--after task]...
  start <task> [--role r] [--model m] [--effort e]
                                  give it a worktree and an agent
  wait                            until an agent has news
  submit <task>                   commit its work and start a review
  review <task>                   start the review again
  rework <task> [text]            send it back (default: the reviewer's notes)
  sync <task>                     bring main into its worktree
  check ["command"]               what must pass before a merge
  merge <task>                    merge an approved task
  ask <question>                  put a question on the board
  finish <summary>                the project is complete
Used by reviewers
  verdict <task> approve|changes --notes "..."

Every command but new, open, move: [--project name] outside the project's folders.
Models, limits and prompts: ${HERE}`;

function main([command, ...argv]) {
  if (!command || ["help", "--help", "-h"].includes(command)) return say(HELP);
  if (!Object.hasOwn(commands, command)) refuse(`No command "${command}". See: ${SELF} --help`);
  const text = { type: "string" }, flag = { type: "boolean" };
  commands[command](parseArgs({ args: argv, allowPositionals: true, options: {
    project: text, base: text, brief: text, title: text, role: text, spec: text, "spec-file": text, after: { type: "string", multiple: true },
    notes: text, runs: text, workers: text, model: text, effort: text, "no-after": flag, done: flag, archived: flag, all: flag, background: flag, "no-open": flag, "no-check": flag } }));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try { main(process.argv.slice(2)); }
  catch (e) {
    if (!(e instanceof Refusal) && !e.code?.startsWith?.("ERR_PARSE_ARGS")) throw e;
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  }
}
