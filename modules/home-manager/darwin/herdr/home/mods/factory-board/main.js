// The factory's projects and tasks. Beside a manager it shows that project (props.project);
// as a page in the center (props.page) or opened over the window it shows any of them, and starts new ones. A card opens the task's details:
// its agents, report, review notes and brief.
// State belongs to the `factory` command: this reads `factory status --all` and runs commands.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle, Scrollbar, TextareaState, Textarea, TextView } from "gpui-base";
import { checking, closeOverlay, exec, hc, home, nextCommand, notify, props, readTextFile, run, setBadge, setShared, settings, shared, terminals, theme, watchFolder } from "herdr";
import { view, showAgent, showTerminal } from "./where.js";

const MONO = "Geist Mono";
const COLUMNS = [
  { id: "needs", name: "Needs you", color: "blocked" },
  { id: "working", name: "Working", color: "working" },
  { id: "review", name: "Review", color: "accent" },
  { id: "queued", name: "Queued", color: "dim" },
  { id: "done", name: "Done", color: "done" },
];
const ARCHIVED = { id: "archived", name: "Archived", color: "dim" };
const PLACE = { queued: "queued", stopped: "queued", working: "working", submitted: "review", review: "review", changes: "review", approved: "review", done: "done" };
const LEAD = "manager";
// A project's managers: the lead, then any hired for an area of their own.
const managersOf = (project) => [{ id: LEAD, title: project.manager.title ?? "Manager", terminal: project.manager.terminal, question: project.question },
  ...(project.managers ?? [])];
const agentOf = (task) => (task.status === "review" ? task.reviewer : task.status === "working" ? task.terminal : null);
const WORDS = { working: "working", blocked: "needs you", error: "hit an error", done: "finished its turn", idle: "idle" };

function age(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 1 ? "<1m" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}
// "feat(voice): mood" → "Mood": the kind of commit says little on a card that names its task.
function plain(title) {
  const s = title.replace(/^[a-z]+(\([^)]*\))?!?:\s*/, "");
  return s ? s[0].toUpperCase() + s.slice(1) : title;
}

export default class FactoryBoard extends View {
  init(_props, cx) {
    this.projects = null;
    this.shown = props()?.project ?? null;
    this.picked = props()?.task ?? null; // task id
    this.tab = null; // report | review | brief; null picks the most useful one
    this.report = null;
    this.creating = false;
    this.archived = false; // shows the archived tasks instead of the board
    this.roles = {};
    this.error = "";
    this.busy = false;
    this.armed = null; // the button waiting for its second click
    this.width = 0;
    this.height = 0;
    this.answers = new Map(); // one input per asking manager
    this.to = LEAD; // who the message goes to
    this.message = InputState.new({ placeholder: "Message the manager" });
    this.message.on("submit", (_e, cx) => this.sendMessage(cx));
    this.name = InputState.new({ placeholder: "my-project" });
    this.brief = TextareaState.new({ rows: 6 });
    this.handle = cx.focus_handle();
    if (checking()) return;
    // The page takes the keyboard when it shows, so typing doesn't reach the agent behind it.
    if (props()?.page) cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand().catch(() => null);
        if (command === null) return;
        if (command !== "focus") continue;
        this.handle.focus();
        // The sidebar's "New factory" button opens the page on its form.
        const sector = shared("factory.creating"); // the group whose + was pressed
        if (sector) { setShared("factory.creating", null); this.creating = true; this.sector = typeof sector === "string" ? sector : null; this.error = ""; this.name.focus(); cx.notify(); }
      }
    });
    this.reload(cx);
    cx.timer.every(30000, (cx) => this.reload(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        try { await watchFolder(`${home()}/.local/state/factory`); } catch { return; }
        this.reload(cx);
      }
    });
  }

  close() {
    for (const s of [...[...this.answers.values()].flatMap((x) => [x.input, x.scroll]), this.message, this.name, this.brief]) s.release?.();
  }

  factory(args) {
    return exec(`${home()}/.local/bin/factory`, args, { timeout: 120000 });
  }

  reload(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await this.factory(["status", "--all"]);
        if (r.code !== 0) throw new Error(r.stderr);
        // Who can take tasks, for changing a task's runner.
        const { roles } = JSON.parse(await readTextFile(`${home()}/.config/factory/config.json`).catch(() => null) ?? "{}");
        this.roles = Object.fromEntries(Object.entries(roles ?? {}).filter(([id]) => !["manager", "reviewer"].includes(id)));
        this.projects = JSON.parse(r.stdout).sort((a, b) => b.updated - a.updated);
        this.prepareAnswers();
        this.loadReport(cx);
      } catch (e) {
        this.projects ??= [];
        this.error = String(e.message ?? e).trim();
      }
      cx.notify();
    });
  }

  act(args, cx, then) {
    if (this.busy) return;
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await this.factory(args);
        if (r.code === 0) then?.();
        else this.error = (r.stderr || r.stdout).trim();
      } catch (e) { this.error = String(e.message ?? e); }
      this.busy = false;
      this.reload(cx);
    });
  }

  // An answer box for each question. Inputs can't be made while rendering, so reload() calls this.
  prepareAnswers() {
    for (const { project, ...rest } of this.projects) for (const m of managersOf(rest)) {
      const key = `${project}/${m.id}`;
      if (!m.question || this.answers.has(key)) continue;
      const input = InputState.new({ placeholder: "Answer" });
      input.on("submit", (_e, cx) => this.sendAnswer(project, m.id, cx));
      this.answers.set(key, { input, scroll: ScrollHandle.new() });
    }
  }

  sendAnswer(project, id, cx) {
    const { input } = this.answers.get(`${project}/${id}`), text = input.value().trim();
    if (text) this.act(["answer", "--project", project, "--manager", id, "--", text], cx, () => input.set_value(""));
  }

  // The manager the message box writes to.
  addressee(project) {
    const all = managersOf(project);
    return all.find((m) => m.id === this.to) ?? all[0];
  }

  sendMessage(cx) {
    const text = this.message.value().trim(), project = this.current();
    if (!text || !project || this.sending) return;
    const to = this.addressee(project);
    this.sending = true;
    this.error = "";
    cx.spawn(async (cx) => {
      const r = await hc(["send", to.terminal, "--", text]).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      this.sending = false;
      if (r.code === 0) {
        this.message.set_value("");
        notify({ title: `Sent to ${project.project}'s ${to.title}`, level: "success", timeout: 2000 });
      } else this.error = (r.stderr || r.stdout || "Couldn't reach the manager.").trim();
      cx.notify();
    });
    cx.notify();
  }

  create(cx) {
    const name = this.name.value().trim(), brief = this.brief.value().trim();
    if (!name || !brief) { this.error = "Enter a name and a brief."; return cx.notify(); }
    this.act(["new", name, "--brief", brief, ...(this.sector ? ["--sector", this.sector] : [])], cx, () => {
      this.creating = false;
      this.shown = name;
      this.dismiss();
    });
  }

  dismiss() {
    if (props()?.overlay) closeOverlay(props().overlay);
    else if (props()?.page) showTerminal();
  }

  current() {
    return this.projects?.find((p) => p.project === this.shown) ?? (props()?.project ? null : this.projects?.[0]);
  }

  task() {
    return this.current()?.tasks.find((x) => x.id === this.picked) ?? null;
  }

  pick(id, cx) {
    this.picked = this.picked === id ? null : id;
    this.tab = null;
    this.report = null;
    this.loadReport(cx);
    cx.notify();
  }

  // The worker's report: the one in its folder while it is still there, else the copy kept with the project.
  loadReport(cx) {
    const project = this.current(), id = this.picked;
    if (!project || !id) return;
    cx.spawn(async (cx) => {
      let text = null;
      for (const file of [`${project.workspace}/${id}/.factory-report.md`, `${home()}/.local/state/factory/${project.project}/${id}.report.md`]) {
        text ??= await readTextFile(file).catch(() => null);
      }
      if (this.picked !== id || this.report === (text ?? "")) return;
      this.report = text ?? "";
      cx.notify();
    });
  }

  // What the task is doing or waiting for, in one line.
  note(task, project, live) {
    const agent = live.get(agentOf(task));
    const who = task.status === "review" ? "Reviewer" : "Worker";
    if (task.launching) return "Starting…";
    if (["working", "review"].includes(task.status)) {
      if (!agent) return `${who} is gone`;
      return ["blocked", "error"].includes(agent.status) ? agent.report?.msg ?? `${who} ${WORDS[agent.status]}` : `${who} ${WORDS[agent.status] ?? "starting"}`;
    }
    if (task.status === "queued") {
      const open = task.after.filter((id) => project.tasks.find((x) => x.id === id)?.status !== "done");
      return open.length ? `Waits for ${open.join(", ")}` : "Ready to start";
    }
    return { stopped: "Stopped", submitted: "Waits for a reviewer", changes: "Changes requested", approved: "Approved, waits to merge" }[task.status] ?? "";
  }

  // ---- elements

  button(id, label, onClick, { primary = false, danger = false, enabled = true } = {}) {
    const t = theme(), on = enabled && !this.busy;
    return h_flex().id(id).h(28).px(11).items_center().flex_none().rounded(7).border_1()
      .border_color(danger ? t.blocked : primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).text_color(danger ? t.blocked : primary ? t.solid_foreground : t.foreground)
      .text_size(12).when(!on, (el) => el.opacity(0.5)).when(on, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click(onClick)).child(label);
  }

  // Runs a command on the second click within four seconds, so a stray one never stops an agent.
  twice(id, args, cx) {
    if (this.armed === id) { this.armed = null; return this.act(args, cx); }
    this.armed = id;
    cx.notify();
    cx.timer.after(4000, (cx) => { if (this.armed === id) { this.armed = null; cx.notify(); } });
  }

  confirm(id, label, sure, args) {
    const armed = this.armed === id;
    return this.button(id, armed ? sure : label, (_e, cx) => this.twice(id, args, cx), { danger: armed });
  }

  // A quiet action in a line of text.
  link(id, label, onClick) {
    const t = theme();
    return div().id(id).flex_none().text_size(11.5).text_color(this.armed === id ? t.foreground : t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => onClick(cx)).child(label);
  }

  // Who takes the task next: a click gives it to another role, with that role's own model.
  runner(task, project) {
    const t = theme(), mine = this.roles[task.role];
    return v_flex().w_full().gap(6)
      .child(h_flex().w_full().flex_wrap().gap(4).items_center().child(div().flex_none().pr(4).text_size(11.5).text_color(t.dim).child("Runs as"))
        .children(Object.entries(this.roles).map(([id, role]) => {
          const on = id === task.role;
          return h_flex().id(`role-${id}`).h(24).px(8).flex_none().items_center().rounded(6).border_1().border_color(on ? t.muted : t.border).bg(on ? t.selected : t.surface)
            .text_size(12).text_color(on ? t.foreground : t.muted).tooltip(`${role.model}: ${role.use}`)
            .when(!on && !this.busy, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.act(["edit", task.id, "--role", id, "--project", project.project], cx)))
            .child(id);
        })))
      .when(Boolean(mine), (el) => el.child(div().font_family(MONO).text_size(10.5).text_color(t.dim).child(`${task.model ?? mine.model} · ${task.effort ?? mine.effort} effort`)));
  }

  meta(t, task, extra = []) {
    // Whose task it is, once a project has several managers.
    const project = this.current(), owner = project?.managers?.length ? managersOf(project).find((m) => m.id === (task.manager ?? LEAD))?.title : null;
    return h_flex().w_full().gap(8).items_center().font_family(MONO).text_size(10.5).text_color(t.dim)
      .child(div().flex_none().text_color(t.muted).child(task.id)).child(div().flex_none().child([task.repo && `${task.repo}:`, task.role, task.model, task.effort].filter(Boolean).join(" ")))
      .when(Boolean(owner), (el) => el.child(div().min_w(0).truncate().child(owner)))
      .when(task.rounds > 0, (el) => el.child(div().flex_none().child(`round ${task.rounds + 1}`)))
      .children(extra).child(div().flex_1()).child(div().flex_none().child(age(task.since)));
  }

  card(task, column, live, project) {
    const t = theme(), agent = live.get(agentOf(task)), on = this.picked === task.id;
    const box = v_flex().id(`task-${task.id}`).w_full().flex_none().px(11).rounded(8).border_1().cursor_pointer()
      .bg(on ? t.selected : t.surface).border_color(on ? t.muted : column.id === "needs" ? t.blocked : t.border).hover((s) => s.bg(on ? t.selected : t.hover))
      .on_click((_e, cx) => this.pick(task.id, cx));
    if (task.status === "done" || task.archived) return box.py(7).gap(3).child(div().w_full().truncate().text_size(12.3).text_color(t.muted).child(plain(task.title))).child(this.meta(t, task));
    const color = column.id === "needs" ? t.blocked : agent?.status === "working" ? t.working : t.dim;
    return box.py(10).gap(6)
      .child(div().w_full().whitespace_normal().text_size(12.8).text_color(t.foreground).child(plain(task.title)))
      .child(h_flex().w_full().gap(7).items_center().text_size(11.5).text_color(column.id === "needs" ? t.blocked : t.muted)
        .child(div().size(6).flex_none().rounded(3).bg(color).when(agent?.status === "working", (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1600 })))
        .child(div().flex_1().min_w(0).truncate().child(this.note(task, project, live))))
      .child(this.meta(t, task));
  }

  column(column, tasks, live, wide, project) {
    const t = theme(), list = ["done", "archived"].includes(column.id) ? [...tasks].sort((a, b) => b.since - a.since) : tasks;
    return v_flex().gap(6)
      .when(wide, (el) => (tasks.length ? el.flex_1().min_w(0) : el.w(120).flex_none()).h_full()).when(!wide, (el) => el.w_full().flex_none())
      .child(h_flex().h(24).gap(7).items_center().flex_none().text_size(12)
        .child(div().size(7).rounded(4).bg(tasks.length ? t[column.color] : t.border))
        .child(div().text_color(tasks.length ? t.muted : t.dim).child(column.name))
        .child(div().text_color(t.dim).child(String(tasks.length)))
        .when(column.id === "done" && tasks.length > 0, (el) => el.child(div().flex_1())
          .child(this.link("archive-done", this.armed === "archive-done" ? "Archive them all?" : "Archive all", (cx) => this.twice("archive-done", ["archive", "--done", "--project", project.project], cx)))))
      .child(v_flex().id(`col-${column.id}`).gap(6).when(wide, (el) => el.flex_1().min_h(0).overflow_y_scrollbar())
        .children(list.map((task) => this.card(task, column, live, project))));
  }

  details(task, project, live, wide) {
    const t = theme(), name = `${project.project}-${task.id}`;
    const worker = live.get(task.terminal), reviewer = live.get(task.reviewer);
    const hasFolder = !["queued", "done"].includes(task.status), running = live.has(agentOf(task)) || Boolean(task.launching);
    const tabs = [["report", "Report", this.report], ["review", "Review", task.notes], ["brief", "Brief", task.spec]].filter((x) => x[2]);
    const tab = tabs.find((x) => x[0] === this.tab) ?? (task.status === "changes" ? tabs.find((x) => x[0] === "review") : null) ?? tabs[0];
    const agent = (id, label, x) => h_flex().id(id).h(32).px(10).gap(8).items_center().rounded(7).border_1().border_color(t.border).cursor_pointer().hover((s) => s.bg(t.hover)).text_size(12)
      .on_click(() => { showAgent(x.address); this.dismiss(); })
      .child(div().size(6).flex_none().rounded(3).bg(t[x.status] ?? t.dim)).child(div().flex_1().child(label))
      .child(div().text_color(t.dim).child(WORDS[x.status] ?? "starting")).child(div().text_color(t.muted).child("Open"));
    return v_flex().id("task-details").min_h(0).rounded(8).border_1().border_color(t.border).bg(t.surface)
      .when(wide, (el) => el.w(Math.max(380, Math.min(560, this.width * 0.36))).flex_none().h_full()).when(!wide, (el) => el.w_full().flex_1())
      .child(v_flex().flex_none().p(14).gap(10).border_b(1).border_color(t.border)
        .child(h_flex().gap(8).items_start()
          .child(div().flex_1().min_w(0).whitespace_normal().text_size(14).font_semibold().child(plain(task.title)))
          .child(h_flex().id("details-close").size(24).flex_none().items_center().justify_center().rounded(6).text_color(t.muted).cursor_pointer().tooltip("Close").hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { this.picked = null; cx.notify(); }).child("×")))
        .child(this.meta(t, task, task.after.length ? [div().min_w(0).truncate().child(`after ${task.after.join(", ")}`)] : []))
        .when(!worker && !reviewer && task.status !== "done", (el) => el.child(div().text_size(12).text_color(t.muted).child(this.note(task, project, live))))
        .when(Boolean(worker), (el) => el.child(agent("open-worker", "Worker", worker)))
        .when(Boolean(reviewer), (el) => el.child(agent("open-reviewer", "Reviewer", reviewer)))
        .when(!running && !task.archived && task.status !== "done", (el) => el.child(this.runner(task, project)))
        .child(h_flex().gap(8)
          .when(hasFolder, (el) => el
            .child(this.button("see-changes", "Changes", () => this.show(task, project, name, worker, "changes"), { primary: true }))
            .child(this.button("see-files", "Files", () => this.show(task, project, name, worker, "files"))))
          .child(div().flex_1())
          .when(Boolean(worker || reviewer), (el) => el.child(this.confirm(`stop-${task.id}`, "Stop", "Stop its agents?", ["stop", task.id, "--project", project.project])))
          .when(!running, (el) => el.child(this.button("archive", task.archived ? "Unarchive" : "Archive", (_e, cx) =>
            this.act([task.archived ? "unarchive" : "archive", task.id, "--project", project.project], cx, () => { this.picked = null; }))))))
      .child(h_flex().flex_none().h(38).px(8).gap(2).items_center().children(tabs.map(([id, label]) =>
        h_flex().id(`tab-${id}`).h(26).px(9).items_center().rounded(6).text_size(12).cursor_pointer().bg(tab?.[0] === id ? t.selected : t.surface).text_color(tab?.[0] === id ? t.foreground : t.muted)
          .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { this.tab = id; cx.notify(); }).child(label))))
      .child(div().id(`text-${task.id}-${tab?.[0]}`).flex_1().min_h(0).px(14).pb(14).overflow_y_scrollbar().text_size(12.5).text_color(t.foreground)
        .when(Boolean(tab), (el) => el.child(TextView.markdown(`md-${task.id}-${tab[0]}`, tab[2]).raw_html(false).selectable(true))));
  }

  show(task, project, name, worker, child) {
    view({ terminal: worker?.address ?? null, parent: managersOf(project).find((m) => m.id === (task.manager ?? LEAD))?.terminal ?? null, name, cwd: `${project.workspace}/${task.id}` }, child);
    this.dismiss();
  }

  form() {
    const t = theme();
    const label = (text) => div().text_size(11.5).text_color(t.dim).child(text);
    const field = (el) => el.px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground);
    const sectors = shared("factory.status")?.sectors ?? {}, under = sectors[this.sector] ?? Object.values(sectors)[0];
    return v_flex().w_full().gap(8).p(14).rounded(8).bg(t.surface).border_1().border_color(t.border)
      .when(Boolean(under), (el) => el.child(label(`Under ${under}`)))
      .child(label("Name")).child(field(Input.new(this.name).h(34)))
      .child(label("What should it build?")).child(field(Textarea.new(this.brief).h(130).py(8)))
      .child(h_flex().gap(8).justify_end().pt(4)
        .child(this.button("cancel", "Cancel", (_e, cx) => { this.creating = false; this.error = ""; cx.notify(); }))
        .child(this.button("create", this.busy ? "Starting…" : "Start factory", (_e, cx) => this.create(cx), { primary: true })));
  }

  // The text takes its own height up to `room`, then scrolls.
  question(project, manager, room) {
    const t = theme(), { input, scroll } = this.answers.get(`${project.project}/${manager.id}`), id = `question-text-${manager.id}`, withJiyu = manager.question.with === "jiyu";
    return v_flex().w_full().flex_none().gap(9).p(12).rounded(8).bg(t.surface).border_1().border_color(withJiyu ? t.border : t.blocked)
      .child(h_flex().gap(8).text_size(11.5).child(div().flex_1().text_color(withJiyu ? t.muted : t.blocked).child(`${manager.title} asks${withJiyu ? " Jiyu" : ""}`)).child(div().text_color(t.dim).child(manager.question.at ? age(manager.question.at) : "")))
      .child(div().relative().w_full().flex_none()
        .child(v_flex().id(id).w_full().max_h(room).overflow_y_scroll().track_scroll(scroll).pr(10).text_size(13).text_color(t.foreground)
          .child(div().w_full().flex_none().child(TextView.markdown(`question-${manager.id}`, manager.question.text).raw_html(false).selectable(true))))
        .child(Scrollbar.vertical(id).absolute().inset_0()))
      .child(h_flex().gap(8).items_center()
        .child(Input.new(input).flex_1().h(32).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
        .child(this.button(`answer-${manager.id}`, "Send", (_e, cx) => this.sendAnswer(project.project, manager.id, cx), { primary: true })));
  }

  render() {
    const t = theme(), project = this.current(), pinned = Boolean(props()?.project);
    const live = new Map(terminals().filter((x) => x.state === "live").map((x) => [x.address, x]));
    const stuck = (task) => ["blocked", "error"].includes(live.get(agentOf(task))?.status);
    const waitingIn = (p) => managersOf(p).filter((m) => m.question && m.question.with !== "jiyu").length + p.tasks.filter(stuck).length;
    const waiting = (this.projects ?? []).reduce((n, p) => n + waitingIn(p), 0);
    if (!checking() && waiting !== this.badge) { this.badge = waiting; setBadge(waiting ? String(waiting) : null); }

    const wide = this.width >= 900;
    const groups = Object.fromEntries(COLUMNS.map((c) => [c.id, []]));
    groups.archived = [];
    for (const task of project?.tasks ?? []) groups[task.archived ? "archived" : stuck(task) ? "needs" : PLACE[task.status]].push(task);
    const shelved = groups.archived.length, onBoard = (project?.tasks.length ?? 0) - shelved;
    const to = project ? this.addressee(project) : null, manager = live.get(to?.terminal), managers = project ? managersOf(project) : [], task = this.task();
    const busyAgents = (project?.tasks ?? []).filter((x) => live.get(agentOf(x))?.status === "working").length;

    const root = v_flex().id("factory-board").size_full().min_h(0).p(14).gap(12).bg(t.background).text_color(t.foreground)
      .track_focus(this.handle)
      .when(Boolean(props()?.page), (el) => el.rounded(10).border_1().border_color(t.border))
      .on_size_change((size, cx) => { this.width = size.width / settings().zoom; this.height = size.height / settings().zoom; cx.notify(); })
      .child(h_flex().flex_none().gap(8).items_center()
        .children(pinned ? [...(project?.logo ? [image(project.logo).size(18).flex_none().rounded(4)] : []), div().text_size(14).font_semibold().child(this.shown)] : (this.projects ?? []).map((p) =>
          h_flex().id(`project-${p.project}`).h(28).px(10).gap(6).items_center().flex_none().rounded(7).text_size(12.8).cursor_pointer()
            .bg(p === project ? t.selected : t.background).text_color(p === project ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { this.shown = p.project; this.picked = null; this.archived = false; this.creating = false; this.error = ""; cx.notify(); })
            .when(waitingIn(p) > 0, (el) => el.child(div().size(6).rounded(3).bg(t.blocked)))
            .when(Boolean(p.logo), (el) => el.child(image(p.logo).size(16).flex_none().rounded(4)))
            .child(p.project)))
        .child(div().flex_1())
        .when(Boolean(project) && this.width >= 420, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim)
          .child(`${busyAgents} of ${project.maxWorkers} agents working · ${project.runs} of ${project.maxRuns} launches`)))
        .when(shelved > 0 || this.archived, (el) => el.child(this.button("archived", this.archived ? "Back to the board" : `Archived ${shelved}`, (_e, cx) => { this.archived = !this.archived; this.picked = null; cx.notify(); })))
        .when(!pinned && !this.creating, (el) => el.child(this.button("new", "New factory", (_e, cx) => { this.creating = true; this.sector = null; this.error = ""; this.name.focus(); cx.notify(); }))));

    if (this.error) root.child(div().w_full().flex_none().whitespace_normal().text_size(12).text_color(t.blocked).child(this.error));
    if (this.creating) return root.child(this.form());
    if (!this.projects) return root;
    if (!project) return root.child(div().text_size(12.8).text_color(t.muted).child("No factories yet. Start one with New factory."));

    // A question gets the room the tasks don't need: all of it on an empty board, else about half.
    const asking = managers.filter((m) => m.question), empty = !this.archived && !onBoard;
    const room = Math.max(120, ((empty ? this.height - 170 : this.height * 0.55) / Math.max(1, asking.length)) - 90);
    for (const m of asking) root.child(this.question(project, m, room));
    if (project.status === "finished") root.child(div().w_full().flex_none().text_size(12.8).text_color(t.muted).child(project.summary));
    const shownColumns = this.archived ? [ARCHIVED] : COLUMNS.filter((c) => groups[c.id].length || (wide && !task && c.id !== "needs"));
    const board = (wide ? h_flex().items_start() : v_flex()).id("columns").flex_1().min_h(0).min_w(0).gap(wide ? 12 : 14)
      .when(wide, (el) => el.h_full()).when(!wide, (el) => el.w_full().overflow_y_scrollbar())
      .children(shownColumns.map((c) => this.column(c, groups[c.id], live, wide, project)))
      .when(!this.archived && !onBoard, (el) => el.child(div().text_size(12.8).text_color(t.muted).child(shelved ? "Every task is archived." : "No tasks yet. The manager adds them once it has a plan.")));
    return root
      .child(h_flex().flex_1().min_h(0).w_full().gap(12).items_start()
        .when(wide || !task, (el) => el.child(board)).when(Boolean(task), (el) => el.child(this.details(task, project, live, wide))))
      .when(managers.length > 1, (el) => el.child(h_flex().flex_none().flex_wrap().gap(4).items_center()
        .child(div().flex_none().pr(4).text_size(11.5).text_color(t.dim).child("Message"))
        .children(managers.map((m) => h_flex().id(`to-${m.id}`).h(24).px(8).gap(6).flex_none().items_center().rounded(6).border_1().text_size(12).cursor_pointer()
          .border_color(m.id === to.id ? t.muted : t.border).bg(m.id === to.id ? t.selected : t.surface).text_color(m.id === to.id ? t.foreground : t.muted)
          .tooltip(m.duty ?? "Leads the factory").hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { this.to = m.id; cx.notify(); })
          .child(div().size(6).flex_none().rounded(3).bg(t[live.get(m.terminal)?.status] ?? t.dim)).child(m.title)))))
      .child(h_flex().flex_none().gap(8).items_center()
        .when(project.tasks.some((x) => live.has(agentOf(x))), (el) => el.child(this.confirm("stop-all", "Stop all agents", "Stop every agent?", ["stop", "--all", "--project", project.project])))
        .child(Input.new(this.message).flex_1().min_w(0).h(30).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground).when(!manager, (el) => el.opacity(0.4)))
        .child(this.button("send", this.sending ? "Sending…" : "Send", (_e, cx) => this.sendMessage(cx), { enabled: Boolean(manager) && !this.sending }))
        .when(!pinned || !manager, (el) => el.child(this.button("open", `${manager ? "Go to" : "Restart"} ${managers.length > 1 ? to.title : "manager"}`, (_e, cx) =>
          this.act(["open", project.project, "--manager", to.id], cx, () => this.dismiss()), { primary: !manager }))));
  }
}
