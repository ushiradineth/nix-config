// Home: the dashboard beside Jiyu's terminal. Jiyu writes the briefing, the managers write their reports,
// and issues are conversations between the person and Jiyu. What waits for the person and the performance
// numbers are read live from the factories. Jiyu picks the sections and their order: `factory home`.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, Textarea, TextareaState, TextView } from "gpui-base";
import { checking, exec, focused, home, panes, run, shared, terminals, theme, watchFolder } from "herdr";
import { showAgent } from "./where.js";

const DAY = 86400000;
const HOUR = 3600000;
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
// A picture travels as its path, where it was pasted: the clipboard's saved in `images`, a file of the person's in
// backticks, as its path may hold spaces. One can also stand on a line of its own.
const PASTED = /`\/[^`\n]+\.(?:png|jpe?g|gif|webp)`|\/\S+\/\.local\/state\/factory\/images\/\d+\.png/gi;
const SPACE = "\u00a0"; // after each word laid out on its own, so the gap is the font's
const MARKER = "[Image]"; // the pill drawn over it counts them in reading order, as a sent message does
const bare = (path) => path.replace(/^`|`$/g, "");
const inText = (path) => (/\/\.local\/state\/factory\/images\/\d+\.png$/.test(path) ? path : `\`${path}\``);
// A picture's path as it is pasted: plain, in quotes, or with its spaces escaped.
const PATH = /(?<![^\s'"`(])(['"`]?)((?:~|\/(?:Users|Volumes|private|tmp|var))\/[^\n'"`]*?\.(?:png|jpe?g|gif|webp))\1(?![\w/])/gi;
const PICTURE = /^\/.+\.(png|jpe?g|gif|webp)$/i;
const SAVE_PICTURE = `on run argv
set shot to the clipboard as «class PNGf»
set out to open for access POSIX file (item 1 of argv) with write permission
write shot to out
close access out
end run`;
const isPicture = (line) => PICTURE.test(line) && !line.match(PASTED);
const picturesIn = (text) => (text ?? "").split("\n").flatMap((line) => (isPicture(line) ? [line] : (line.match(PASTED) ?? []).map(bare)));
const wordsIn = (text) => { let n = 0; return text.split("\n").filter((line) => !isPicture(line)).join("\n").replace(PASTED, () => `[Image ${++n}]`).trim(); };
const titleOf = (text) => wordsIn(text).split("\n").find((line) => line.trim()) ?? "Picture";
// Herdr draws pictures only from its own folder, so each one shown has a small copy there, named after its path.
// Arguments: the folder, then a name and a path for each. Prints "name width height"; copies no longer shown go.
const PREVIEWS = "data/factory-home/pictures";
const previewOf = (path) => `${[...path].reduce((n, c) => (Math.imul(n, 31) + c.codePointAt(0)) >>> 0, 7).toString(36)}-${path.length}.png`;
const MAKE_PREVIEWS = `umask 077; mkdir -p "$1" && cd "$1" || exit 1; shift; keep=" "
size() { sips -g pixelWidth -g pixelHeight "$1" 2>/dev/null | awk '/pixel/ { printf " %s", $2 }'; }
while [ $# -gt 1 ]; do
  keep="$keep$1 "
  if [ ! -f "$1" ] && [ -f "$2" ]; then
    big=$(size "$2" | awk '{ print ($1 > 1600 || $2 > 1600) ? "-Z 1600" : "" }')
    sips $big -s format png "$2" --out "$1" >/dev/null 2>&1
  fi
  [ -f "$1" ] && echo "$1$(size "$1")"
  shift 2
done
for f in *; do case "$keep" in *" $f "*) ;; *) rm -f "$f" ;; esac; done`;
const isDue = ({ due, timed }) => due !== null && Date.now() >= (timed ? due : due + DAY);

export default class FactoryHome extends View {
  init(_props, cx) {
    this.projects = null;
    this.page = null; // what `factory home` holds
    this.error = "";
    this.busy = false;
    this.prompts = new Map(); // a stuck agent → what it asks to be allowed
    this.open = null; // the issue, or the manager as "project/id", whose conversation takes the center
    this.thread = ScrollHandle.new(); // its conversation
    this.newest = 0; // the row of its newest message, as last drawn
    this.replies = new Map(); // one text box per issue
    this.unsent = new Set(); // the text boxes with something in them
    this.previews = new Map(); // picture → { file, w, h }, its small copy
    this.looked = new Map(); // a path as pasted → the picture there, or null
    this.lookups = new Set(); // those still running
    this.full = null; // the picture shown large over the page
    this.previewed = null; // the paths it last ran for; none yet, so the first run clears old copies // the pictures those were made for
    this.newIssue = this.box("New issue", "new", (text) => ["home", "issue", "--", text]);
    if (checking()) return;
    this.reload(cx);
    cx.timer.every(30000, (cx) => this.reload(cx));
    cx.timer.every(2000, (cx) => { this.readPrompts(cx); this.markRead(); });
    cx.spawn(async (cx) => {
      for (;;) {
        try { await watchFolder(`${home()}/.local/state/factory`); } catch { return; }
        this.reload(cx);
      }
    });
  }

  close() {
    for (const input of [...this.replies.values(), this.newIssue]) input.release?.();
  }

  factory(args) {
    return exec(`${home()}/.local/bin/factory`, args, { timeout: 120000 });
  }

  reload(cx) {
    cx.spawn(async (cx) => {
      try {
        const [status, page] = await Promise.all([this.factory(["status", "--all"]), this.factory(["home"])]);
        for (const r of [status, page]) if (r.code !== 0) throw new Error(r.stderr || r.stdout);
        const said = (page) => `${page?.on} ${page?.issues.reduce((n, x) => n + x.thread.length, 0)} ${this.projects?.reduce((n, p) => n + (p.chat?.length ?? 0), 0)}`, before = said(this.page);
        this.page = JSON.parse(page.stdout);
        this.projects = JSON.parse(status.stdout).sort((a, b) => a.project.localeCompare(b.project));
        if (said(this.page) !== before) this.toNewest(cx);
        this.markRead();
        if (this.open !== null && !this.shown()) this.show(null, cx); // put away
        this.prepareAnswers();
        this.preview(cx);
        this.keepDrafts();
        this.loadError = "";
      } catch (e) { this.loadError = String(e?.message ?? e).trim(); }
      cx.notify();
    });
  }

  // Rows can only be scrolled to once they are drawn.
  toNewest(cx) {
    cx.timer.after(60, (cx) => { if (this.newest >= 0) this.thread.scroll_to_item(this.newest); cx.notify(); });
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
      if (["allow", "deny"].includes(args[0])) this.prompts.delete(args[1]); // read again: it may have moved on
      this.reload(cx);
    });
  }

  // A text box that grows with its text. Enter sends, Shift+Enter starts a line.
  box(placeholder, key, command) {
    const input = TextareaState.new({ placeholder });
    input.set_auto_grow(1, 12);
    input.send = (cx) => {
      if (this.lookups.size) return cx.spawn(async (cx) => { await Promise.all(this.lookups); input.send(cx); });
      // Each picture's marker gives way to its path.
      const { text: written, tokens } = input.content(), text = [...tokens].sort((a, b) => b.range.start - a.range.start)
        .reduce((all, { range, token }) => `${all.slice(0, range.start).replace(/(\S)$/, "$1 ")}${inText(token.id)}${all.slice(range.end).replace(/^(\S)/, " $1")}`, written).trim();
      // What was typed while it was sent stays.
      if (text) this.act(command(text), cx, () => { if (input.value() === written) { input.set_value(""); this.unsent.delete(key); } });
    };
    input.on("change", (_e, cx) => { if (input.value().trim()) this.unsent.add(key); else this.unsent.delete(key); this.findPaths(input, cx); cx.notify(); });
    input.on("submit", ({ shift }, cx) => {
      if (shift) return;
      // The box has already put Enter's line break in, at the cursor.
      const at = input.selected_range().start;
      if (input.value()[at - 1] === "\n") { input.set_selected_range({ start: at - 1, end: at }); input.replace(""); }
      input.send(cx);
    });
    input.on("paste_other", (_e, cx) => this.paste(input, key, cx));
    return input;
  }

  // Keeps the clipboard's picture as a file only the person can read, and marks its place in the text.
  // `factory home archive` deletes it.
  paste(input, key, cx) {
    const folder = `${home()}/.local/state/factory/images`, file = `${folder}/${Date.now()}.png`;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("/bin/sh", ["-c", 'umask 077; mkdir -p "$1" && osascript -e "$3" "$2" || { rm -f "$2"; exit 1; }', "sh", folder, file, SAVE_PICTURE]);
        this.error = r.code === 0 ? "" : "There is no picture to paste.";
        if (r.code === 0) {
          input.replace_with_token({ id: file, text: MARKER });
          this.unsent.add(key);
          this.preview(cx);
        }
      } catch (e) { this.error = String(e?.message ?? e); }
      cx.notify();
    });
  }

  // The path of a picture on this Mac becomes its marker too. Each path is looked up once.
  findPaths(input, cx) {
    for (const [raw, , found] of input.value().matchAll(PATH)) {
      if (this.looked.has(raw)) { if (this.looked.get(raw)) this.swap(input, raw, cx); continue; }
      const path = found.replace(/^~/, home()).replace(/\\(.)/g, "$1");
      this.looked.set(raw, null);
      let done;
      const lookup = new Promise((resolve) => { done = resolve; });
      this.lookups.add(lookup);
      cx.spawn(async (cx) => {
        try {
          if ((await exec("/bin/test", ["-f", path])).code !== 0) return;
          this.looked.set(raw, path);
          this.swap(input, raw, cx);
        } catch { /* it stays text */ } finally { this.lookups.delete(lookup); done(); }
      });
    }
  }
  swap(input, raw, cx) {
    const m = [...input.value().matchAll(PATH)].find((m) => m[0] === raw);
    if (!m) return;
    const start = m.index, end = start + raw.length, at = input.selected_range().start, now = start + MARKER.length;
    input.set_selected_range({ start, end });
    input.replace_with_token({ id: this.looked.get(raw), text: MARKER });
    const to = at >= end ? at - end + now : at > start ? now : at;
    input.set_selected_range({ start: to, end: to });
    this.preview(cx);
    cx.notify();
  }
  // Pictures in unsent text look unused to the program, which deletes those after a day. A new date keeps them.
  keepDrafts() {
    const files = [...this.replies.values(), this.newIssue].flatMap((input) => input.tokens().map(({ token }) => token.id)).filter((path) => inText(path) === path);
    if (!files.length || Date.now() - (this.kept ?? 0) < HOUR) return; // a touch is a change in the watched folder
    this.kept = Date.now();
    exec("/usr/bin/touch", ["-c", ...files]).catch(() => {});
  }

  // One run at a time: an older one ending last would delete what a newer one made.
  preview(cx) {
    if (this.previewing) return;
    const paths = [...new Set([...this.list().flatMap((x) => [x, ...x.thread]), ...this.projects.flatMap((p) => p.chat ?? [])].flatMap((m) => picturesIn(m.text)).concat([...this.replies.values(), this.newIssue].flatMap((input) => input.tokens().map(({ token }) => token.id))))];
    if (paths.join("\n") === this.previewed) return;
    this.previewing = true;
    cx.spawn(async (cx) => {
      const r = await exec("/bin/sh", ["-c", MAKE_PREVIEWS, "sh", `${home()}/.config/herdr-app/${PREVIEWS}`, ...paths.flatMap((x) => [previewOf(x), x])]).catch(() => null);
      const made = new Map((r?.stdout ?? "").trim().split("\n").map((line) => line.split(" ")).map(([name, w, h]) => [name, { file: `${PREVIEWS}/${name}`, w: Number(w), h: Number(h) }]));
      this.previewing = false;
      if (r?.code !== 0) return; // the next reload tries again
      this.previews = new Map(paths.filter((x) => made.get(previewOf(x))?.h).map((x) => [x, made.get(previewOf(x))]));
      this.previewed = paths.join("\n");
      cx.notify();
      this.preview(cx);
    });
  }

  // A picture at most this big, else its path.
  // A pasted picture in the middle of a text. A click shows it large.
  pill(t, path, label, height) {
    const p = this.previews.get(path), h = height - 4;
    return h_flex().h(height).px(3).pr(6).gap(5).flex_none().items_center().rounded(5).bg(t.raised).border_1().border_color(t.border).text_size(11.5).text_color(t.foreground)
      .when(Boolean(p), (el) => el.child(image(p.file).h(h).w(Math.min(40, Math.max(8, Math.round(p.w * h / p.h)))).flex_none().rounded(3))).child(label);
  }
  // A message with pasted pictures. Text can't hold elements, so its words are laid out one by one.
  withPictures(t, id, text) {
    let n = 0;
    const words = (text) => text.split(/\s+/).filter(Boolean).map((word) => div().max_w_full().child(word + SPACE));
    return v_flex().w_full().gap(2).children(text.split("\n").map((line) => {
      const parts = [];
      let from = 0;
      for (const m of line.matchAll(PASTED)) {
        const path = bare(m[0]), i = ++n;
        parts.push(...words(line.slice(from, m.index)), div().id(`home-pill-${id}-${i}`).flex_none().cursor_pointer().on_click((_e, cx) => this.enlarge(path, cx)).mr(4).child(this.pill(t, path, `Image ${i}`, 20)));
        from = m.index + m[0].length;
      }
      return h_flex().w_full().min_h(20).flex_wrap().gap_y(2).items_center().children([...parts, ...words(line.slice(from))]);
    }));
  }
  enlarge(path, cx) {
    this.full = this.previews.has(path) ? path : null;
    cx.notify();
  }

  picture(t, path, w, h, onClick = "") {
    const p = this.previews.get(path);
    if (!p) return div().text_size(11.5).text_color(t.dim).child(path);
    const scale = Math.min(1, w / p.w, h / p.h);
    const drawn = image(p.file).w(Math.round(p.w * scale)).h(Math.round(p.h * scale)).flex_none().rounded(6);
    return onClick ? div().id(onClick).flex_none().cursor_pointer().on_click((_e, cx) => this.enlarge(path, cx)).child(drawn) : drawn;
  }

  // Inputs can't be made while rendering, so reload() makes one for each question and issue.
  prepareAnswers() {
    for (const { id, status, summary } of this.page.issues) {
      if (status === "archived" || summary || this.replies.has(id)) continue;
      this.replies.set(id, this.box("Reply", id, (text) => ["home", "reply", String(id), "--", text]));
    }
    for (const p of this.projects) for (const m of managersOf(p)) {
      const key = `${p.project}/${m.id}`;
      if (!this.replies.has(key)) this.replies.set(key, this.box("Message", key, (text) => ["chat", "--project", p.project, "--manager", m.id, "--", text]));
    }
  }

  // The chat with a manager, in the shape of an issue. Its last word from the manager is new until the person opens it.
  chatWith(key) {
    for (const project of this.projects) for (const m of managersOf(project)) {
      if (`${project.project}/${m.id}` !== key) continue;
      const thread = (project.chat ?? []).filter((x) => x.manager === m.id), last = thread.at(-1);
      const asks = Boolean(m.question) && m.question.with !== "jiyu";
      return { id: key, project, manager: m, thread, asks, fresh: last?.by === "manager" && last.at > (this.page.read?.[key] ?? 0),
        name: m.title.toLowerCase().includes(project.project.toLowerCase()) ? m.title : `${project.project[0].toUpperCase()}${project.project.slice(1)}'s ${m.title}` };
    }
    return null;
  }

  // ---- elements

  link(t, id, label, onClick) {
    return div().id(id).flex_none().text_size(11.5).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => onClick(cx)).child(label);
  }

  dot(t, color) {
    return div().size(6).flex_none().rounded(3).bg(color);
  }

  // An issue's dot. Its color is the status, and hovering it says which.
  status(t, id, label, color) {
    return h_flex().id(id).size(14).mx(-4).flex_none().items_center().justify_center().tooltip(label).child(this.dot(t, color));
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

  // Someone who wrote or asks: a click opens the chat.
  caller(t, x) {
    return this.line(t, `home-chat-${x.id}`, (_e, cx) => this.show(x.id, cx)).child(this.dot(t, t.accent)).child(this.mark(t, x.project))
      .child(div().flex_none().text_color(t.foreground).child(x.name))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(titleOf(x.asks ? x.manager.question.text : x.thread.at(-1).text)));
  }

  // A command an agent waits to have allowed. Allow and Deny answer exactly what is shown, or nothing.
  approval(t, project, who, x, prompt) {
    const id = x.address, act = (name, text, options) => [`home-${name}-${id}`, text, (cx) => this.act([name, id, prompt.key], cx), options];
    return v_flex().w_full().gap(9).p(12).rounded(8).bg(t.surface).border_1().border_color(t.blocked)
      .child(h_flex().w_full().gap(8).items_center().text_size(12.8).child(this.mark(t, project))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(`${project.project} · ${who}`))
        .child(this.group(t, [[`home-terminal-${id}`, "Open its terminal", () => showAgent(id), { icon: "terminal" }], act("deny", "Deny", { icon: "reject" }), act("allow", "Allow", { icon: "accept", primary: true })])))
      .when(Boolean(prompt.title) || prompt.marks.length > 0, (el) => el.child(h_flex().w_full().flex_wrap().gap(6).items_center().text_size(12)
        .when(Boolean(prompt.title), (el) => el.child(div().text_color(t.muted).child(prompt.title)))
        .children(prompt.marks.map((mark) => div().flex_none().px(6).py(1).rounded(5).border_1().border_color(t.blocked).text_size(11).text_color(t.blocked).child(mark)))))
      .child(div().id(`home-command-${id}`).w_full().max_h(260).overflow_y_scroll().px(9).py(7).rounded(6).bg(t.background).font_family("monospace").text_size(11.5).text_color(t.foreground).whitespace_normal().child(prompt.command))
      .when(Boolean(prompt.reason), (el) => el.child(div().w_full().text_size(12).text_color(t.muted).whitespace_normal().child(prompt.reason)))
      .when(prompt.expires, (el) => el.child(div().text_size(12).text_color(t.blocked).child("Denied by itself soon if you don't answer")));
  }

  // What stuck agents ask, read once for each time they get stuck.
  readPrompts(cx) {
    const stuck = terminals().filter((x) => x.state === "live" && isStuck(x)), now = new Set(stuck.map((x) => x.address));
    for (const address of this.prompts.keys()) if (!now.has(address)) this.prompts.delete(address);
    for (const x of stuck) {
      const asks = `${x.status_ms} ${x.report?.msg}`;
      const known = this.prompts.get(x.address), tries = known?.asks === asks ? known.tries : 0;
      if (known?.asks === asks && (known.prompt || known.reading || tries >= 5)) continue; // the status can be there before the prompt is drawn
      this.prompts.set(x.address, { asks, prompt: null, tries: tries + 1, reading: true });
      cx.spawn(async (cx) => {
        const r = await this.factory(["approval", x.address]).catch(() => null), kept = this.prompts.get(x.address);
        if (kept?.asks !== asks) return;
        kept.reading = false;
        if (r?.code !== 0) return;
        kept.prompt = JSON.parse(r.stdout);
        cx.notify();
      });
    }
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
    return h_flex().w_full().flex_wrap().items_center().text_size(13).text_color(t.foreground).children(text.split(/\s+/).filter(Boolean).map((raw) => {
      const strong = bold || raw.includes("**"), word = raw.replaceAll("**", "");
      if (raw.split("**").length % 2 === 0) bold = !bold;
      const [, before, name, after] = word.match(/^([^\w]*)([\w-]+)(.*)$/) ?? [], project = this.projects.find((p) => p.project === name);
      if (!project || /^[\w./-]*\w/.test(after)) return div().when(strong, (el) => el.font_semibold()).child(word + SPACE);
      return h_flex().flex_none().items_center().when(Boolean(before), (el) => el.child(before))
        .child(h_flex().h(21).pl(3).pr(7).gap(5).items_center().rounded(6).bg(t.raised).border_1().border_color(t.border).text_size(12).child(this.mark(t, project)).child(name))
        .child(after + SPACE);
    }));
  }

  inbox(t, live) {
    const questions = [], stuck = [], quiet = [];
    const agent = (id, project, who, x) => {
      const prompt = this.prompts.get(x.address)?.prompt;
      return prompt ? this.approval(t, project, who, x, prompt) : this.line(t, `home-stuck-${id}`, () => showAgent(x.address)).child(this.dot(t, t.blocked))
        .child(div().flex_none().text_color(t.foreground).child(`${project.project} · ${who}`))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(x.report?.msg ?? (x.status === "error" ? "Hit an error" : "Needs you")));
    };
    for (const p of this.projects) {
      for (const m of managersOf(p)) {
        const x = live.get(m.terminal);
        if (m.question?.with === "jiyu") quiet.push(p.project);
        const chat = this.chatWith(`${p.project}/${m.id}`);
        if (chat.asks || chat.fresh) questions.push(this.caller(t, chat));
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

  // Jiyu took this issue and is working right now.
  isOn(x) {
    if (x.manager) return x.thread.at(-1)?.by === "person" && terminals().some((a) => a.address === x.manager.terminal && a.status === "working");
    return this.page.on === x.id && !x.hold && !x.summary && terminals().some((a) => a.address === this.page.jiyu && a.status === "working");
  }

  // Where an issue stands, in the person's words. Before they accept it, whose turn it is; after, how the work goes.
  standing(t, x) {
    const p = this.projects.find((p) => p.project === x.project), at = p?.handed?.find((h) => h.issue === x.id);
    const asks = p && managersOf(p).some((m) => m.question?.issue === x.id && m.question.with !== "jiyu");
    if (this.isOn(x)) return ["Jiyu is on it", t.working, 2];
    if (x.status === "review") return ["Your call", t.accent, 0];
    if (x.hold) return ["On hold", t.dim, 5];
    if (x.ready) return ["Ready to try", t.accent, 1];
    if (x.status === "yours" || x.needs || asks) return ["Needs you", t.accent, 1];
    if (x.status === "jiyu") return ["With Jiyu", t.muted, 2];
    if (x.status === "complete") return [x.summary ? "Complete" : "Jiyu finishes it", t.done, 6];
    return at?.taken ? ["In progress", t.working, 3] : ["Waiting", t.muted, 4];
  }

  list() {
    return this.page.issues.filter((x) => x.status !== "archived");
  }

  // The list keeps to the bottom of the page and inside it.
  issues(t) {
    const list = this.list().map((x) => [x, this.standing(t, x)])
      .sort(([a, [, , i]], [b, [, , j]]) => i - j || (a.due ?? Infinity) - (b.due ?? Infinity) || a.id - b.id);
    return v_flex().w_full().min_h(0).gap(10)
      .child(v_flex().id("home-issues").mx(-8).min_h(0).overflow_y_scroll().gap(4).children(list.map(([x, standing]) => this.head(t, x, standing))))
      .child(this.writing(t, this.newIssue, "new"));
  }

  // The conversation takes the center by zooming this pane over Jiyu's terminal; the dashboard stays on its right.
  pane() {
    return panes().find((p) => p.mod === "factory-home");
  }
  // What the center shows: an issue, or a chat with a manager.
  shown() {
    return typeof this.open === "string" ? this.chatWith(this.open) : this.list().find((x) => x.id === this.open);
  }
  markRead() {
    const x = this.page && this.projects && this.hasCenter() && this.pane().tab === focused()?.tab ? this.shown() : null; // open, and in the tab on screen
    if (x?.fresh) this.factory(["home", "read", x.id]).catch(() => {});
  }
  hasCenter() {
    const pane = this.pane();
    return Boolean(pane) && (pane.zoomed || panes().filter((p) => p.tab === pane.tab).length === 1);
  }
  show(id, cx) {
    const pane = this.pane();
    this.open = id;
    if (pane && pane.zoomed !== (id !== null)) run("pane.zoom", { pane: pane.pane });
    this.replies.get(id)?.focus();
    cx.notify();
    if (id !== null) this.toNewest(cx);
    if (typeof id === "string") cx.timer.after(300, () => this.markRead());
  }

  // Buttons that act on one thing, as one control. Each is what `button` takes.
  group(t, buttons) {
    return h_flex().flex_none().rounded(7).border_1().border_color(t.input).bg(t.raised).children(buttons.map(([id, text, onClick, options], i) =>
      this.button(t, id, text, onClick, options).h(26).border_0().when(i > 0, (el) => el.border_l_1().border_color(t.input))
        .rounded(0).when(i === 0, (el) => el.rounded_l(6)).when(i === buttons.length - 1, (el) => el.rounded_r(6))));
  }

  button(t, id, text, onClick, { primary = false, off = "", icon = "", lit = false } = {}) {
    const idle = this.busy || Boolean(off);
    return h_flex().id(id).h(28).px(icon ? 0 : 12).when(Boolean(icon), (el) => el.w(30)).flex_none().items_center().justify_center().rounded(7).border_1().text_size(12)
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : lit ? t.accent : t.foreground)
      .when(Boolean(off || icon), (el) => el.tooltip(off ? `${text}: ${off[0].toLowerCase()}${off.slice(1)}` : text))
      .when(idle, (el) => el.opacity(0.5)).when(!idle, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => onClick(cx))).child(icon ? svg(`mods/factory-home/${icon}.svg`).size(14) : text);
  }

  writing(t, input, key) {
    return h_flex().w_full().flex_none().gap(8).items_end()
      .child(Textarea.new(input).token(({ token, range, line_height }) => this.pill(t, token.id, `Image ${input.tokens().filter((x) => x.range.start <= range.start).length}`, line_height)).on_token_click(({ token }, cx) => this.enlarge(token.id, cx)).flex_1().min_w(0).min_h(32).px(10).py(6).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
      .when(this.unsent.has(key), (el) => el.child(this.button(t, `home-send-${key}`, "Send", (cx) => input.send(cx), { primary: true, icon: "send" }).size(32)));
  }

  // Jiyu's picture is `picture` in home.json, else a letter.
  face(t) {
    return this.page.picture ? image(this.page.picture).size(24).flex_none().rounded_full()
      : h_flex().size(24).flex_none().rounded_full().items_center().justify_center().bg(t.accent).text_size(11).font_bold().text_color(t.solid_foreground).child("J");
  }

  // An issue's line. A click opens its conversation, or closes it.
  head(t, x, [label, color]) {
    const before = ["jiyu", "review"].includes(x.status), open = x.id === this.open && this.hasCenter();
    return h_flex().id(`home-issue-${x.id}`).w_full().flex_none().min_h(28).px(8).py(5).gap(9).items_center().rounded(7).text_size(12.8).cursor_pointer()
      .when(open, (el) => el.bg(t.selected)).hover((s) => s.bg(open ? t.selected : t.hover))
      .on_click((_e, cx) => this.show(open ? null : x.id, cx))
      .child(this.status(t, `home-status-${x.id}`, label, color))
      .child(div().flex_1().min_w(0).truncate().text_color(x.status === "complete" ? t.muted : t.foreground).child(titleOf(x.text)))
      .when(Boolean(x.urgent) && x.status !== "complete", (el) => el.child(svg("mods/factory-home/urgent.svg").size(12).flex_none().text_color(t.accent)))
      .when(x.due !== null && x.status !== "complete", (el) => el.child(div().flex_none().text_size(11.5).text_color(isDue(x) ? t.blocked : t.dim).child(dueText(x))))
      .when(Boolean(x.project) && !before, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(x.project)));
  }

  // Like a chat: Jiyu on the left, the person on the right, what happened in between. Messages in a row from one side
  // sit together, with Jiyu's picture at the last. The time shows where the talk picks up again.
  conversation(t, x) {
    const me = home().split("/").filter(Boolean).pop() ?? "You", all = x.manager ? x.thread : [x, ...x.thread], face = () => (x.manager ? div().size(24).flex_none().p(4).child(this.mark(t, x.project)) : this.face(t)), side = (m) => (m && !m.event ? m.by : null);
    const middle = () => h_flex().w_full().py(6).gap(7).items_center().justify_center().text_size(11.5).text_color(t.muted);
    const rows = [];
    all.forEach((m, i) => {
      if (m.event) {
        rows.push(middle().child(this.dot(t, { accepted: t.done, done: t.done, started: t.working, resumed: t.done }[m.event] ?? t.dim))
          .child({ accepted: `${me} accepted this`, handed: `Jiyu gave this to ${x.project}`, started: `${x.project} started`, done: `${me} is done with this`, hold: `${me} put this on hold`, resumed: `${me} resumed this`, yours: `Jiyu left this to ${me}` }[m.event] ?? m.event)
          .child(div().text_size(11).text_color(t.dim).child(sentAt(m.at))));
        return;
      }
      const pause = (a, b) => b.at - a.at > 10 * 60000, late = i === 0 || pause(all[i - 1], m);
      if (late) rows.push(middle().text_size(11).text_color(t.dim).child(sentAt(m.at)));
      const mine = m.by === "person", first = late || side(all[i - 1]) !== m.by, last = side(all[i + 1]) !== m.by || pause(m, all[i + 1]);
      const inline = Boolean(m.text.match(PASTED)), said = m.text.split("\n").filter((line) => !isPicture(line)).join("\n").trim(), pictures = m.text.split("\n").filter(isPicture);
      const bubble = v_flex().max_w(680).min_w(0).gap(8).px(13).py(7).rounded(17).bg(mine ? t.selected : t.background).border_1().border_color(mine ? t.selected : t.border).text_size(12.8).text_color(t.foreground)
        .when(!first, (el) => (mine ? el.rounded_tr(5) : el.rounded_tl(5))).when(!last, (el) => (mine ? el.rounded_br(5) : el.rounded_bl(5)))
        .when(Boolean(said), (el) => el.child(inline ? this.withPictures(t, `${x.id}-${i}`, said) : TextView.markdown(`home-issue-${x.id}-${i}`, lines(said)).raw_html(false).selectable(true)))
        .children(pictures.map((file, n) => this.picture(t, file, 640, 420, `home-picture-${x.id}-${i}-${n}`)));
      rows.push(mine ? h_flex().w_full().mt(first ? 6 : 0).pl(64).justify_end().child(bubble)
        : h_flex().w_full().mt(first ? 6 : 0).pr(40).gap(8).items_end().child(last ? face() : div().w(24).flex_none()).child(h_flex().flex_1().min_w(0).child(bubble)));
    });
    if (this.isOn(x)) rows.push(h_flex().w_full().mt(6).gap(8).items_end().child(face())
      .child(h_flex().h(34).px(13).gap(4).items_center().rounded(17).border_1().border_color(t.border).text_size(16).text_color(t.muted)
        .children([0, 1, 2].map((i) => div().w(7).flex_none().frames([0, 1, 2, 3].map((n) => (n === i ? "•" : "·")), 260)))));
    this.newest = rows.length - 1;
    return v_flex().id(`home-thread-${x.id}`).w_full().min_h(0).gap(3).overflow_y_scroll().track_scroll(this.thread).children(rows.map((row) => row.flex_none()));
  }

  // The buttons that change an issue sit at the top, away from Send. A decision waits until the text box is empty.
  chat(t, x) {
    if (x.manager) return this.managerChat(t, x);
    const id = String(x.id), [label, color] = this.standing(t, x), done = x.status === "complete", reply = this.replies.get(x.id);
    const off = this.unsent.has(x.id) ? "Send or clear your reply first" : "";
    const act = (name, text, options) => [`home-${name}-${id}`, text, (cx) => this.act(["home", name, id], cx), { icon: name, ...options }];
    const accepted = ["waiting", "handed"].includes(x.status), actions = [
      ["jiyu", "waiting", "handed"].includes(x.status) && !x.hold && act("urgent", x.urgent ? "Not urgent" : "Urgent", { lit: Boolean(x.urgent) }),
      accepted && (x.hold ? act("resume", "Resume") : act("hold", "Put on hold")),
      (["jiyu", "review"].includes(x.status) || Boolean(x.hold)) && act("reject", "Reject", { off }),
      x.status === "review" && act("accept", "Accept", { primary: true, off }),
      (accepted && !x.hold || x.status === "yours") && ["home-done-" + id, "Done", (cx) => this.act(["home", "done", id, String(x.thread.length)], cx), { icon: "archive", primary: Boolean(x.ready), off }],
      done && Boolean(x.summary) && act("archive", "Archive"),
    ].filter(Boolean);
    return v_flex().flex_1().min_w(0).h_full().min_h(0).px(24).pt(38).pb(16).gap(14)
      .child(h_flex().w_full().flex_none().gap(9).items_center()
        .child(this.status(t, "home-chat-status", label, color))
        .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_medium().child(titleOf(x.text)))
        .when(actions.length > 0, (el) => el.child(this.group(t, actions)))
        .child(this.closer(t)))
      .child(this.conversation(t, x).flex_1())
      .when(done && Boolean(x.summary), (el) => el.child(div().w_full().flex_none().p(12).rounded(8).bg(t.surface).text_size(12.8).child(TextView.markdown(`home-summary-${id}`, lines(x.summary ?? "")).raw_html(false).selectable(true))))
      .when(!(done && x.summary) && Boolean(reply), (el) => el.child(this.writing(t, reply, x.id)));
  }

  closer(t) {
    return h_flex().id("home-close").size(28).flex_none().items_center().justify_center().rounded(7).cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Close").on_click((_e, cx) => this.show(null, cx)).child(svg("mods/pane/close.svg").size(13));
  }
  managerChat(t, x) {
    return v_flex().flex_1().min_w(0).h_full().min_h(0).px(24).pt(38).pb(16).gap(14)
      .child(h_flex().w_full().flex_none().gap(9).items_center().child(this.mark(t, x.project))
        .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_medium().child(x.name))
        .child(this.button(t, "home-chat-terminal", "Open its terminal", () => showAgent(x.manager.terminal), { icon: "terminal" }))
        .child(this.closer(t)))
      .child(this.conversation(t, x).flex_1())
      .child(this.writing(t, this.replies.get(x.id), x.id));
  }

  // Every manager, to start a chat with.
  managers(t, live) {
    const all = this.projects.flatMap((p) => managersOf(p).map((m) => this.chatWith(`${p.project}/${m.id}`))).filter((x) => live.has(x.manager.terminal));
    return h_flex().w_full().flex_none().flex_wrap().gap(6).px(18).children(all.map((x) => h_flex().id(`home-manager-${x.id}`).h(26).pl(5).pr(9).gap(6).flex_none().items_center().rounded(7).border_1()
      .border_color(t.border).bg(x.id === this.open && this.hasCenter() ? t.selected : t.raised).text_size(12).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(`Chat with ${x.name}`)
      .on_click((_e, cx) => this.show(x.id === this.open && this.hasCenter() ? null : x.id, cx)).child(this.mark(t, x.project)).child(x.manager.title).when(x.fresh || x.asks, (el) => el.child(this.dot(t, t.accent)))));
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
    const open = this.page && this.projects && this.hasCenter() ? this.shown() : null;
    const root = v_flex().id("factory-home").h_full().min_h(0).bg(t.background).text_color(t.foreground);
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
    root.child(div().id("factory-home-scroll").flex_1().min_h(150).overflow_y_scrollbar().child(body)).when(Boolean(issues), (el) => el.child(this.managers(t, new Map(terminals().filter((x) => x.state === "live").map((x) => [x.address, x])))).child(issues));
    if (this.previews.has(this.full)) {
      return h_flex().id("home-full").size_full().p(24).items_center().justify_center().bg(t.background).cursor_pointer()
        .tooltip("Close").on_click((_e, cx) => { this.full = null; cx.notify(); }).child(this.picture(t, this.full, open ? 1500 : 420, 860));
    }
    return h_flex().size_full().min_h(0).items_start().bg(t.background).text_color(t.foreground)
      .when(Boolean(open), (el) => el.child(this.chat(t, open)))
      .child(open ? root.w_2_5().flex_none().border_l_1().border_color(t.border) : root.flex_1().min_w(0));
  }
}
