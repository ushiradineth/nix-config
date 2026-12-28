// Home: the dashboard beside Jiyu's terminal. What waits for the person, where each factory stands and
// what finished since they last looked are read live from the factories. The briefing, priorities and
// reminders are Jiyu's words, and Jiyu picks the sections and their order: `factory home`.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { checking, exec, home, shared, terminals, theme, watchFolder } from "herdr";
import { showAgent } from "./where.js";

const MONO = "Geist Mono";
const DAY = 86400000;
const LEAD = "manager";
const managersOf = (project) => [{ id: LEAD, ...project.manager, title: project.manager.title ?? "Manager", question: project.question }, ...(project.managers ?? [])];
const agentOf = (task) => (task.status === "review" ? task.reviewer : task.status === "working" ? task.terminal : null);
const isStuck = (agent) => ["blocked", "error"].includes(agent?.status);
const isOpen = (task) => !task.archived && task.status !== "done";

function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
}
// "feat(voice): mood" → "Mood"
function plain(title) {
  const s = title.replace(/^[a-z]+(\([^)]*\))?!?:\s*/, "");
  return s ? s[0].toUpperCase() + s.slice(1) : title;
}
// Markdown joins single line breaks; a question's options read better on their own lines.
const lines = (text) => text.replace(/([^\n])\n(?!\n)/g, "$1  \n");
// When a reminder is due: "Today 09:00", "Tomorrow", "31 Jan".
function dueText({ due, timed }) {
  const at = new Date(due), start = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(at) - start(new Date())) / DAY);
  const day = days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday"
    : `${at.getDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][at.getMonth()]}`;
  return timed ? `${day} ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` : day;
}
const isDue = ({ due, timed }) => due !== null && Date.now() >= (timed ? due : due + DAY);

export default class FactoryHome extends View {
  init(_props, cx) {
    this.projects = null;
    this.page = null; // what `factory home` holds
    this.error = "";
    this.busy = false;
    this.answers = new Map(); // one input per asking manager
    if (checking()) return;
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
    for (const input of this.answers.values()) input.release?.();
  }

  factory(args) {
    return exec(`${home()}/.local/bin/factory`, args, { timeout: 120000 });
  }

  reload(cx) {
    cx.spawn(async (cx) => {
      try {
        const [status, page] = await Promise.all([this.factory(["status", "--all"]), this.factory(["home"])]);
        for (const r of [status, page]) if (r.code !== 0) throw new Error(r.stderr || r.stdout);
        this.projects = JSON.parse(status.stdout).sort((a, b) => a.project.localeCompare(b.project));
        this.page = JSON.parse(page.stdout);
        this.prepareAnswers();
        this.loadError = "";
      } catch (e) { this.loadError = String(e?.message ?? e).trim(); }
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
      } catch (e) { this.error = String(e?.message ?? e); }
      this.busy = false;
      this.reload(cx);
    });
  }

  // Inputs can't be made while rendering, so reload() makes one for each question.
  prepareAnswers() {
    for (const p of this.projects) for (const m of managersOf(p)) {
      const key = `${p.project}/${m.id}`;
      if (!m.question || m.question.with === "jiyu" || this.answers.has(key)) continue;
      const input = InputState.new({ placeholder: "Answer" });
      input.on("submit", (_e, cx) => this.answer(p.project, m.id, cx));
      this.answers.set(key, input);
    }
  }

  answer(project, id, cx) {
    const input = this.answers.get(`${project}/${id}`), text = input.value().trim();
    if (text) this.act(["answer", "--project", project, "--manager", id, "--", text], cx, () => input.set_value(""));
  }

  // ---- elements

  link(t, id, label, onClick) {
    return div().id(id).flex_none().text_size(11.5).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => onClick(cx)).child(label);
  }

  dot(t, color) {
    return div().size(6).flex_none().rounded(3).bg(color);
  }

  // A line that goes somewhere. The negative margin lines its text up with the section titles.
  line(t, id, onClick) {
    return h_flex().id(id).mx(-8).px(8).min_h(30).py(5).gap(9).items_center().rounded(7).text_size(12.8).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(onClick);
  }

  // The project's logo, else its letter in the color the sidebar gives its space.
  mark(t, project) {
    const color = t[shared("space.colors")?.[project.manager.space]];
    return project.logo ? image(project.logo).size(16).flex_none().rounded(4)
      : h_flex().size(16).flex_none().rounded(4).items_center().justify_center().bg(color ?? t.raised).text_size(9.5).font_bold().text_color(color ? t.solid_foreground : t.muted).child(project.project[0].toUpperCase());
  }

  question(t, project, manager) {
    const key = `${project.project}/${manager.id}`, input = this.answers.get(key);
    return v_flex().w_full().gap(10).p(12).rounded(8).bg(t.surface).border_1().border_color(t.blocked)
      .child(h_flex().gap(8).items_center().text_size(11.5).child(this.mark(t, project))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(`${project.project} · ${manager.title}`))
        .child(div().flex_none().text_color(t.dim).child(ago(manager.question.at))))
      .child(div().w_full().text_size(13).text_color(t.foreground).child(TextView.markdown(`home-question-${key}`, lines(manager.question.text)).raw_html(false).selectable(true)))
      .when(Boolean(input), (el) => el.child(h_flex().gap(8).items_center()
        .child(Input.new(input).flex_1().min_w(0).h(32).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
        .child(h_flex().id(`home-send-${key}`).h(32).px(12).flex_none().items_center().rounded(8).bg(t.solid).text_color(t.solid_foreground).text_size(12)
          .when(this.busy, (b) => b.opacity(0.5)).when(!this.busy, (b) => b.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => this.answer(project.project, manager.id, cx)))
          .child("Send"))));
  }

  // Each section gives its rows, or nothing when it has nothing to say.
  briefing(t) {
    const { briefing } = this.page;
    return briefing && { right: div().flex_none().text_size(11.5).text_color(t.dim).child(ago(briefing.at)),
      rows: [div().w_full().text_size(13).text_color(t.foreground).child(TextView.markdown("home-briefing", lines(briefing.text)).raw_html(false).selectable(true))] };
  }

  inbox(t, live) {
    const questions = [], stuck = [], quiet = [];
    const agent = (id, project, who, x) => this.line(t, `home-stuck-${id}`, () => showAgent(x.address)).child(this.dot(t, t.blocked))
      .child(div().flex_none().text_color(t.foreground).child(`${project.project} · ${who}`))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(x.report?.msg ?? (x.status === "error" ? "Hit an error" : "Needs you")));
    for (const p of this.projects) {
      for (const m of managersOf(p)) {
        const x = live.get(m.terminal);
        if (m.question?.with === "jiyu") quiet.push(p.project);
        else if (m.question) questions.push(this.question(t, p, m));
        if (isStuck(x)) stuck.push(agent(m.terminal, p, m.title, x));
        else if (!x && p.tasks.some((task) => isOpen(task) && (task.manager ?? LEAD) === m.id)) {
          stuck.push(this.line(t, `home-gone-${p.project}-${m.id}`, (_e, cx) => this.act(["open", p.project, "--manager", m.id], cx)).child(this.dot(t, t.blocked))
            .child(div().flex_none().text_color(t.foreground).child(`${p.project} · ${m.title}`))
            .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child("Not running")).child(div().flex_none().text_size(11.5).text_color(t.dim).child("Restart")));
        }
      }
      for (const task of p.tasks) {
        const x = live.get(agentOf(task));
        if (isStuck(x)) stuck.push(agent(x.address, p, task.status === "review" ? `${task.id} review` : task.id, x));
      }
    }
    const rows = [...questions, ...stuck];
    if (quiet.length) rows.push(div().text_size(12).text_color(t.dim).child(`Jiyu is on ${quiet.length === 1 ? "a question" : `${quiet.length} questions`} from ${[...new Set(quiet)].join(", ")}`));
    return rows.length ? { rows } : null;
  }

  priorities(t) {
    const list = this.page.priorities;
    return list.length ? { rows: list.map((text, i) => h_flex().w_full().gap(9).items_start().text_size(12.8)
      .child(div().w(16).flex_none().font_family(MONO).text_size(11).pt(2).text_color(t.dim).child(String(i + 1)))
      .child(div().flex_1().min_w(0).whitespace_normal().text_color(t.foreground).child(text))) } : null;
  }

  factories(t, live) {
    return this.projects.length ? { tight: true, rows: this.projects.map((p) => {
      const open = p.tasks.filter(isOpen), count = (...states) => open.filter((x) => states.includes(x.status)).length;
      const words = [[count("working"), "working"], [count("submitted", "review", "changes", "approved"), "in review"], [count("queued", "stopped"), "queued"]]
        .filter(([n]) => n).map(([n, word]) => `${n} ${word}`).join(" · ");
      const lead = live.get(p.manager.terminal), used = p.runs / p.maxRuns;
      return this.line(t, `home-factory-${p.project}`, (_e, cx) => (lead ? showAgent(p.manager.terminal) : this.act(["open", p.project], cx)))
        .child(this.mark(t, p))
        .child(div().flex_none().text_color(t.foreground).child(p.project))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(words || (p.status === "finished" ? "Finished" : "No open tasks")))
        .child(div().id(`home-runs-${p.project}`).flex_none().font_family(MONO).text_size(10.5).text_color(used >= 0.9 ? t.blocked : t.dim)
          .tooltip(`${p.runs} of ${p.maxRuns} agent launches used`).child(`${p.runs}/${p.maxRuns}`));
    }) } : null;
  }

  // Finished work, by factory. Before the first "Caught up" it goes back a day.
  since(t) {
    const from = this.page.seen ?? Date.now() - DAY;
    const groups = this.projects.map((p) => ({ p, done: p.tasks.filter((x) => x.status === "done" && x.since > from).sort((a, b) => b.since - a.since) })).filter((g) => g.done.length);
    if (!groups.length) return null;
    return { right: this.link(t, "home-seen", "Caught up", (cx) => this.act(["home", "seen"], cx)), rows: groups.map(({ p, done }) => v_flex().w_full().gap(5)
      .child(h_flex().gap(8).items_center().text_size(12).text_color(t.muted).child(this.mark(t, p)).child(p.project))
      .children(done.slice(0, 5).map((x) => h_flex().w_full().pl(24).gap(8).text_size(12.8)
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(plain(x.title)))
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(ago(x.since)))))
      .when(done.length > 5, (el) => el.child(div().pl(24).text_size(12).text_color(t.dim).child(`and ${done.length - 5} more`)))) };
  }

  reminders(t) {
    const list = [...this.page.reminders].sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity));
    return list.length ? { tight: true, rows: list.map((r) => h_flex().w_full().min_h(28).gap(9).items_center().text_size(12.8)
      .child(div().id(`home-done-${r.id}`).size(14).flex_none().rounded_full().border_1().border_color(t.dim).cursor_pointer().tooltip("Done")
        .hover((s) => s.bg(t.done).border_color(t.done)).on_click((_e, cx) => this.act(["home", "done", String(r.id)], cx)))
      .child(div().flex_1().min_w(0).whitespace_normal().text_color(t.foreground).child(r.text))
      .when(r.due !== null, (el) => el.child(div().flex_none().text_size(11.5).text_color(isDue(r) ? t.blocked : t.dim).child(dueText(r))))) } : null;
  }

  render() {
    const t = theme();
    const root = v_flex().id("factory-home").size_full().min_h(0).bg(t.background).text_color(t.foreground);
    const error = this.error || this.loadError;
    const body = v_flex().w_full().px(18).pt(32).pb(16).gap(22) /* the pane's title shows over the top on hover */;
    if (error) body.child(div().w_full().whitespace_normal().text_size(12).text_color(t.blocked).child(error));
    if (this.page && this.projects) {
      const live = new Map(terminals().filter((x) => x.state === "live").map((x) => [x.address, x]));
      for (const { id, title } of this.page.sections) {
        const section = this[id](t, live);
        if (!section) continue;
        body.child(v_flex().w_full().gap(section.tight ? 4 : 8)
          .child(h_flex().w_full().h(18).gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_medium().text_color(t.dim).child(title))
            .when(Boolean(section.right), (el) => el.child(section.right)))
          .child(v_flex().w_full().gap(section.tight ? 0 : 8).children(section.rows)));
      }
    }
    return root.child(div().id("factory-home-scroll").flex_1().min_h(0).overflow_y_scrollbar().child(body));
  }
}
