// Home: the dashboard beside Jiyu's terminal. Jiyu writes the briefing, the managers write their reports,
// and the to-do list is the person's and Jiyu's together. What waits for the person and the performance
// numbers are read live from the factories. Jiyu picks the sections and their order: `factory home`.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { checking, exec, home, shared, terminals, theme, watchFolder } from "herdr";
import { showAgent } from "./where.js";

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
// Markdown joins single line breaks; a question's options read better on their own lines.
const lines = (text) => text.replace(/([^\n])\n(?!\n)/g, "$1  \n");
// When a to-do is due: "Today 09:00", "Tomorrow", "31 Jan".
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
    this.opened = new Set(); // to-dos shown in full
    this.newTodo = InputState.new({ placeholder: "Add a to-do" });
    this.newTodo.on("submit", (_e, cx) => {
      const text = this.newTodo.value().trim();
      if (text) this.act(["home", "todo", "--", text], cx, () => this.newTodo.set_value(""));
    });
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
    for (const input of [...this.answers.values(), this.newTodo]) input.release?.();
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

  // The shared list. Each item says where it stands; only what the person does themselves has a circle to tick.
  // A click opens an item: its full text, Jiyu's notes, and Remove while no factory has it.
  todo(t) {
    const order = ["review", "yours", "new", "approved", "handed"];
    const list = this.page.todos.filter((x) => x.status !== "done").sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || (a.due ?? Infinity) - (b.due ?? Infinity) || a.id - b.id);
    return { gap: 2, rows: [...list.map((x) => this.item(t, x)),
      Input.new(this.newTodo).w_full().h(32).mt(6).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground)] };
  }

  item(t, x) {
    const taken = x.status === "handed" && this.projects.find((p) => p.project === x.project)?.handed?.find((h) => h.todo === x.id)?.taken;
    const [label, color] = { review: ["Your approval", t.accent], yours: ["You", t.dim], new: ["With Jiyu", t.dim], approved: ["Approved", t.done],
      handed: taken ? [`${x.project} is on it`, t.working] : [`Approved, with ${x.project}`, t.done] }[x.status];
    const review = x.status === "review", open = review || this.opened.has(x.id), id = String(x.id);
    const box = v_flex().w_full().gap(5).child(h_flex().w_full().min_h(28).gap(9).items_start().text_size(12.8)
      .child(h_flex().w(14).h(28).flex_none().items_center().justify_center().child(x.status === "yours"
        ? div().id(`home-done-${id}`).size(14).rounded_full().border_1().border_color(t.dim).cursor_pointer().tooltip("Done")
          .hover((s) => s.bg(t.done).border_color(t.done)).on_click((_e, cx) => this.act(["home", "done", id], cx))
        : this.dot(t, color)))
      .child(h_flex().id(`home-todo-${id}`).flex_1().min_w(0).py(5).gap(10).items_start()
        .when(!review, (el) => el.cursor_pointer().on_click((_e, cx) => { if (!this.opened.delete(x.id)) this.opened.add(x.id); cx.notify(); }))
        .child(open ? div().flex_1().min_w(0).whitespace_normal().text_color(t.foreground).child(x.text) : div().flex_1().min_w(0).truncate().text_color(t.foreground).child(x.text))
        .when(x.due !== null, (el) => el.child(div().flex_none().pt(1).text_size(11.5).text_color(isDue(x) ? t.blocked : t.dim).child(dueText(x))))
        .child(div().flex_none().pt(1).text_size(11.5).text_color(color).child(label))));
    if (!open) return box;
    const act = (name, text, args) => h_flex().id(`home-${name}-${id}`).h(26).px(10).items_center().rounded(7).border_1().border_color(t.input).bg(t.raised).text_size(12)
      .when(this.busy, (el) => el.opacity(0.5)).when(!this.busy, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.act(args, cx))).child(text);
    return box
      .when(review && x.by === "jiyu", (el) => el.child(div().pl(23).text_size(11.5).text_color(t.dim).child("Jiyu's idea")))
      .when(Boolean(x.note), (el) => el.child(div().w_full().pl(23).text_size(12.3).text_color(t.muted).child(TextView.markdown(`home-note-${id}`, lines(x.note)).raw_html(false).selectable(true))))
      .when(x.status !== "handed", (el) => el.child(h_flex().pl(23).pt(2).pb(8).gap(8)
        .when(review, (row) => row.child(act("approve", x.project ? `Approve for ${x.project}` : "Approve", ["home", "approve", id])))
        .child(act("remove", "Remove", ["home", "done", id]))));
  }

  // What the managers say: everything new since "Caught up", else their latest.
  reports(t, live) {
    const seen = this.page.seen ?? 0, groups = this.projects.filter((p) => p.reports?.length);
    if (!groups.length) return null;
    const color = { win: t.done, setback: t.working, blocker: t.blocked }, word = { win: "Win", setback: "Setback", blocker: "Blocker" };
    return { gap: 14, right: groups.some((p) => p.reports.at(-1).at > seen) ? this.link(t, "home-seen", "Caught up", (cx) => this.act(["home", "seen"], cx)) : null,
      rows: groups.sort((a, b) => b.reports.at(-1).at - a.reports.at(-1).at).map((p) => {
        const fresh = p.reports.filter((r) => r.at > seen), shown = (fresh.length ? fresh.slice(-4) : p.reports.slice(-1)).reverse(), titles = new Map(managersOf(p).map((m) => [m.id, m.title]));
        return v_flex().w_full().gap(6)
          .child(this.heading(t, live, p, "report").child(div().flex_none().text_size(11.5).text_color(t.dim).child(ago(shown[0].at))))
          .children(shown.map((r) => h_flex().w_full().pl(24).gap(8).items_start().text_size(12.8)
            .child(div().w(52).flex_none().text_color(color[r.kind]).child(word[r.kind]))
            .child(v_flex().flex_1().min_w(0).gap(2)
              .child(div().w_full().whitespace_normal().text_color(fresh.length ? t.foreground : t.muted).child(r.text))
              .when(Boolean(r.next), (el) => el.child(div().w_full().whitespace_normal().text_color(t.dim).child(`Next: ${r.next}`)))
              .when(p.managers?.length > 0, (el) => el.child(div().text_size(11.5).text_color(t.dim).child(titles.get(r.manager) ?? r.manager))))))
          .when(fresh.length > 4, (el) => el.child(div().pl(24).text_size(12).text_color(t.dim).child(`and ${fresh.length - 4} earlier`)));
      }) };
  }

  // Does the product work, does the work pass, and what is the factory changing about itself.
  performance(t, live) {
    const groups = this.projects.filter((p) => p.performance.finished || p.measures?.length || p.lessons?.length);
    const row = (label, text, color = t.foreground) => h_flex().w_full().pl(24).gap(8).items_start().text_size(12.8)
      .child(div().w(68).flex_none().text_color(t.dim).child(label)).child(div().flex_1().min_w(0).whitespace_normal().text_color(color).child(text));
    return groups.length ? { gap: 14, rows: groups.map((p) => {
      const { finished, passed } = p.performance, lesson = p.lessons?.filter((x) => !x.result).at(-1), learned = p.lessons?.filter((x) => x.result).at(-1);
      return v_flex().w_full().gap(6)
        .child(this.heading(t, live, p, "performance").when(finished > 0, (el) => el.child(div().id(`home-passed-${p.project}`).flex_none().text_size(11.5).text_color(t.dim)
          .tooltip("Reviewed tasks that passed their first review").child(`${passed} of ${finished} passed first time`))))
        .children((p.measures ?? []).map((m) => h_flex().w_full().pl(24).gap(10).items_start().text_size(12.8)
          .child(div().flex_1().min_w(0).whitespace_normal().text_color(t.muted).child(m.text))
          .child(div().max_w(180).flex_none().whitespace_normal().text_color(m.result ? t.foreground : t.dim).child(m.result ?? "Not measured"))))
        .when(Boolean(lesson), (el) => el.child(row("Weakness", lesson.weakness)).child(row("Trying", lesson.change, t.muted)))
        .when(Boolean(learned), (el) => el.child(row("Learned", learned.result, t.muted)));
    }) } : null;
  }

  // A factory's name over its lines; a click goes to its manager.
  heading(t, live, p, part) {
    const lead = live.has(p.manager.terminal);
    return h_flex().w_full().gap(8).items_center().child(h_flex().id(`home-${part}-${p.project}`).flex_1().min_w(0).gap(8).items_center().text_size(12.8).text_color(t.muted).cursor_pointer()
      .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => (lead ? showAgent(p.manager.terminal) : this.act(["open", p.project], cx)))
      .child(this.mark(t, p)).child(div().min_w(0).truncate().child(p.project)));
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
        body.child(v_flex().w_full().gap(8)
          .child(h_flex().w_full().h(18).gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_medium().text_color(t.dim).child(title))
            .when(Boolean(section.right), (el) => el.child(section.right)))
          .child(v_flex().w_full().gap(section.gap ?? 8).children(section.rows)));
      }
    }
    return root.child(div().id("factory-home-scroll").flex_1().min_h(0).overflow_y_scrollbar().child(body));
  }
}
