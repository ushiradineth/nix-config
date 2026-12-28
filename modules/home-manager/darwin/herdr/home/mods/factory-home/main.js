// Home: the dashboard beside Jiyu's terminal. Jiyu writes the briefing, the managers write their reports,
// and issues are conversations between the person and Jiyu. What waits for the person and the performance
// numbers are read live from the factories. Jiyu picks the sections and their order: `factory home`.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle, TextView } from "gpui-base";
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
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const clock = (at) => `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
// When something was said: "03:18", or "28 Dec 03:18" on another day.
function sentAt(ms) {
  const at = new Date(ms);
  return at.toDateString() === new Date().toDateString() ? clock(at) : `${at.getDate()} ${MONTHS[at.getMonth()]} ${clock(at)}`;
}
// When an issue is due: "Today 09:00", "Tomorrow", "31 Jan".
function dueText({ due, timed }) {
  const at = new Date(due), start = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(at) - start(new Date())) / DAY);
  const day = days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday"
    : `${at.getDate()} ${MONTHS[at.getMonth()]}`;
  return timed ? `${day} ${clock(at)}` : day;
}
const isDue = ({ due, timed }) => due !== null && Date.now() >= (timed ? due : due + DAY);

export default class FactoryHome extends View {
  init(_props, cx) {
    this.projects = null;
    this.page = null; // what `factory home` holds
    this.error = "";
    this.busy = false;
    this.answers = new Map(); // one input per asking manager
    this.open = undefined; // the one issue shown in full; until the person picks, the first that waits for their call
    this.thread = ScrollHandle.new(); // its conversation
    this.newest = 0; // the row of its newest message, as last drawn
    this.replies = new Map(); // one input per issue
    this.newIssue = InputState.new({ placeholder: "New issue" });
    this.newIssue.on("submit", (_e, cx) => {
      const text = this.newIssue.value().trim();
      if (text) this.act(["home", "issue", "--", text], cx, () => this.newIssue.set_value(""));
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
    for (const input of [...this.answers.values(), ...this.replies.values(), this.newIssue]) input.release?.();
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
        const said = (page) => page?.issues.reduce((n, x) => n + x.thread.length, 0), before = said(this.page);
        this.page = JSON.parse(page.stdout);
        if (said(this.page) !== before) this.toNewest(cx);
        this.prepareAnswers();
        this.loadError = "";
      } catch (e) { this.loadError = String(e?.message ?? e).trim(); }
      cx.notify();
    });
  }

  // Rows can only be scrolled to once they are drawn.
  toNewest(cx) {
    cx.timer.after(60, (cx) => { this.thread.scroll_to_item(this.newest); cx.notify(); });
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

  // Inputs can't be made while rendering, so reload() makes one for each question and issue.
  prepareAnswers() {
    for (const { id, status } of this.page.issues) {
      if (["complete", "archived"].includes(status) || this.replies.has(id)) continue;
      const input = InputState.new({ placeholder: "Reply" });
      input.on("submit", (_e, cx) => {
        const text = input.value().trim();
        if (text) this.act(["home", "reply", String(id), "--", text], cx, () => input.set_value(""));
      });
      this.replies.set(id, input);
    }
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
      gap: 14, rows: briefing.text.split(/\n+/).filter(Boolean).map((text) => this.withPills(t, text)) };
  }

  // A paragraph with each factory's name as a pill. Text can't hold elements, so every word is one and the row wraps.
  withPills(t, text) {
    let bold = false;
    return h_flex().w_full().flex_wrap().items_center().gap_x(4).text_size(13).text_color(t.foreground).children(text.split(/\s+/).filter(Boolean).map((raw) => {
      const strong = bold || raw.includes("**"), word = raw.replaceAll("**", "");
      if (raw.split("**").length % 2 === 0) bold = !bold;
      const [, before, name, after] = word.match(/^([^\w]*)([\w-]+)(.*)$/) ?? [], project = this.projects.find((p) => p.project === name);
      if (!project || /^[\w./-]*\w/.test(after)) return div().when(strong, (el) => el.font_semibold()).child(word);
      return h_flex().flex_none().items_center().when(Boolean(before), (el) => el.child(before))
        .child(h_flex().h(21).pl(3).pr(7).gap(5).items_center().rounded(6).bg(t.raised).border_1().border_color(t.border).text_size(12).child(this.mark(t, project)).child(name))
        .when(Boolean(after), (el) => el.child(after));
    }));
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

  // Where an issue stands, in the person's words. Before they accept it, whose turn it is; after, how the work goes.
  standing(t, x) {
    const p = this.projects.find((p) => p.project === x.project), at = p?.handed?.find((h) => h.issue === x.id);
    const asks = p && managersOf(p).some((m) => m.question?.issue === x.id && m.question.with !== "jiyu");
    if (x.status === "review") return ["Your call", t.accent, 0];
    if (x.hold) return ["On hold", t.dim, 5];
    if (x.status === "yours" || x.needs || asks) return ["Needs you", t.accent, 1];
    if (x.status === "jiyu") return ["Jiyu is thinking", t.dim, 2];
    if (x.status === "complete") return ["Complete", t.done, 6];
    return at?.taken ? ["In progress", t.working, 3] : ["Waiting", t.muted, 4];
  }

  // The list keeps to the bottom of the page and inside it: the open conversation scrolls, and so do long lists around it.
  issues(t) {
    const list = this.page.issues.filter((x) => x.status !== "archived").map((x) => [x, this.standing(t, x)])
      .sort(([a, [, , i]], [b, [, , j]]) => i - j || (a.due ?? Infinity) - (b.due ?? Infinity) || a.id - b.id);
    if (this.open && !list.some(([x]) => x.id === this.open)) this.open = undefined;
    const openId = this.open === undefined ? list.find(([x]) => x.status === "review")?.[0].id : this.open;
    const at = list.findIndex(([x]) => x.id === openId), heads = (some) => some.map(([x, standing]) => this.head(t, x, standing, false));
    const around = (id, some) => v_flex().id(id).w_full().flex_none().max_h(170).overflow_y_scroll().gap(4).children(heads(some));
    return v_flex().w_full().min_h(0).gap(4)
      .when(at < 0, (el) => el.child(v_flex().id("home-issues").w_full().min_h(0).overflow_y_scroll().gap(4).children(heads(list))))
      .when(at > 0, (el) => el.child(around("home-issues-before", list.slice(0, at))))
      .when(at >= 0, (el) => el.child(this.issue(t, ...list[at])))
      .when(at >= 0 && at < list.length - 1, (el) => el.child(around("home-issues-after", list.slice(at + 1))))
      .child(Input.new(this.newIssue).w_full().h(32).mt(6).flex_none().px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground));
  }

  // Jiyu's picture is `picture` in home.json, else a letter.
  face(t) {
    return this.page.picture ? image(this.page.picture).size(24).flex_none().rounded_full()
      : h_flex().size(24).flex_none().rounded_full().items_center().justify_center().bg(t.accent).text_size(11).font_bold().text_color(t.solid_foreground).child("J");
  }

  // An issue's line. A click opens its conversation and closes any other.
  head(t, x, [label, color], open) {
    const before = ["jiyu", "review"].includes(x.status);
    return h_flex().id(`home-issue-${x.id}`).w_full().flex_none().min_h(28).py(5).gap(9).items_center().text_size(12.8).cursor_pointer()
      .on_click((_e, cx) => { this.open = open ? null : x.id; cx.notify(); this.toNewest(cx); })
      .child(this.dot(t, color))
      .child(div().flex_1().min_w(0).truncate().text_color(x.status === "complete" ? t.muted : t.foreground).child(open ? (x.by === "jiyu" ? "Jiyu's idea" : "Your issue") : x.text))
      .when(x.due !== null && !["complete"].includes(x.status), (el) => el.child(div().flex_none().text_size(11.5).text_color(isDue(x) ? t.blocked : t.dim).child(dueText(x))))
      .when(Boolean(x.project) && !before, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(x.project)))
      .child(div().flex_none().text_size(11.5).text_color(color).child(label));
  }

  // Like a chat: Jiyu on the left, the person on the right, what happened in between. Messages in a row from one side
  // sit together, with Jiyu's picture at the last. The time shows where the talk picks up again.
  conversation(t, x) {
    const me = home().split("/").filter(Boolean).pop() ?? "You", all = [x, ...x.thread], side = (m) => (m && !m.event ? m.by : null);
    const middle = () => h_flex().w_full().py(6).gap(7).items_center().justify_center().text_size(11.5).text_color(t.muted);
    const rows = [];
    all.forEach((m, i) => {
      if (m.event) {
        rows.push(middle().child(this.dot(t, { accepted: t.done, started: t.working, resumed: t.done }[m.event] ?? t.dim))
          .child({ accepted: `${me} accepted this`, handed: `Jiyu gave this to ${x.project}`, started: `${x.project} started`, hold: `${me} put this on hold`, resumed: `${me} resumed this`, yours: `Jiyu left this to ${me}` }[m.event] ?? m.event)
          .child(div().text_size(11).text_color(t.dim).child(sentAt(m.at))));
        return;
      }
      const pause = (a, b) => b.at - a.at > 10 * 60000, late = i === 0 || pause(all[i - 1], m);
      if (late) rows.push(middle().text_size(11).text_color(t.dim).child(sentAt(m.at)));
      const mine = m.by === "person", first = late || side(all[i - 1]) !== m.by, last = side(all[i + 1]) !== m.by || pause(m, all[i + 1]);
      const bubble = div().max_w_full().min_w(0).px(13).py(7).rounded(17).bg(mine ? t.selected : t.background).border_1().border_color(mine ? t.selected : t.border).text_size(12.8).text_color(t.foreground)
        .when(!first, (el) => (mine ? el.rounded_tr(5) : el.rounded_tl(5))).when(!last, (el) => (mine ? el.rounded_br(5) : el.rounded_bl(5)))
        .child(TextView.markdown(`home-issue-${x.id}-${i}`, lines(m.text)).raw_html(false).selectable(true));
      rows.push(mine ? h_flex().w_full().mt(first ? 6 : 0).pl(64).justify_end().child(bubble)
        : h_flex().w_full().mt(first ? 6 : 0).pr(40).gap(8).items_end().child(last ? this.face(t) : div().w(24).flex_none()).child(h_flex().flex_1().min_w(0).child(bubble)));
    });
    this.newest = rows.length - 1;
    return v_flex().id(`home-thread-${x.id}`).w_full().min_h(0).gap(3).overflow_y_scroll().track_scroll(this.thread).children(rows.map((row) => row.flex_none()));
  }

  issue(t, x, standing) {
    const id = String(x.id), before = ["jiyu", "review"].includes(x.status);
    const act = (name, text, args, primary = false) => h_flex().id(`home-${name}-${id}`).h(28).px(12).flex_none().items_center().rounded(7).border_1().text_size(12)
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .when(this.busy, (el) => el.opacity(0.5)).when(!this.busy, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => this.act(args, cx))).child(text);
    const done = x.status === "complete", reply = this.replies.get(x.id);
    return v_flex().w_full().min_h(0).px(12).pt(4).pb(12).my(4).gap(10).rounded(8).bg(t.surface).border_1().border_color(t.border).child(this.head(t, x, standing, true))
      .when(done, (el) => el.child(div().w_full().text_size(12.8).text_color(t.foreground).child(TextView.markdown(`home-summary-${id}`, lines(x.summary ?? "")).raw_html(false).selectable(true))))
      .when(!done, (el) => el.child(this.conversation(t, x)))
      .child(h_flex().w_full().flex_none().gap(8).items_center()
        .when(!done && Boolean(reply), (el) => el.child(Input.new(reply).flex_1().min_w(0).h(28).px(10).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground)))
        .when(["waiting", "handed"].includes(x.status), (el) => el.child(x.hold ? act("resume", "Resume", ["home", "resume", id]) : act("hold", "Put on hold", ["home", "hold", id])))
        .when(before || Boolean(x.hold), (el) => el.child(act("reject", "Reject", ["home", "reject", id])))
        .when(x.status === "review", (el) => el.child(act("accept", "Accept", ["home", "accept", id], true)))
        .when(x.status === "yours", (el) => el.child(act("done", "Done", ["home", "archive", id])))
        .when(done, (el) => el.child(act("archive", "Archive", ["home", "archive", id]))));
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
    let issues = null; // keeps to the bottom, whatever its place in the order
    if (error) body.child(div().w_full().whitespace_normal().text_size(12).text_color(t.blocked).child(error));
    if (this.page && this.projects) {
      const live = new Map(terminals().filter((x) => x.state === "live").map((x) => [x.address, x]));
      for (const { id, title } of this.page.sections) {
        if (id === "issues") {
          issues = v_flex().w_full().min_h(0).px(18).pt(6).pb(16).gap(8)
            .child(div().h(18).flex_none().text_size(11.5).font_medium().text_color(t.dim).child(title)).child(this.issues(t));
          continue;
        }
        const section = this[id](t, live);
        if (!section) continue;
        body.child(v_flex().w_full().flex_none().gap(8)
          .child(h_flex().w_full().h(18).gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_medium().text_color(t.dim).child(title))
            .when(Boolean(section.right), (el) => el.child(section.right)))
          .child(v_flex().w_full().gap(section.gap ?? 8).children(section.rows)));
      }
    }
    return root.child(div().id("factory-home-scroll").flex_1().min_h(150).overflow_y_scrollbar().child(body)).when(Boolean(issues), (el) => el.child(issues));
  }
}
