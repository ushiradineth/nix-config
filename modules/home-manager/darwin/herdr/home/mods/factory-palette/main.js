// The command palette of the factory layout: a few actions, and every project by name.
// Type to filter, up and down to choose, Enter to run, Esc to leave.
// The actions belong to the bottom bar (factory-status), which the keys use too.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { closeOverlay, keys, layout, props, run, shared, spaces, theme, window } from "herdr";
import { search, windowStart } from "./lib/search.js";

const I = (name) => `mods/workspace-chrome/${name}.svg`;
const ROWS = 11;
const find = (node, id) => (node?.id === id ? node : (node?.children ?? []).reduce((hit, c) => hit ?? find(c, id), null));

export default class FactoryPalette extends View {
  init(_props, cx) {
    this.at = 0;
    this.from = 0;
    this.input = InputState.new({ placeholder: "Run a command or go to a project" });
    this.input.on("change", (_e, cx) => { this.at = 0; this.from = 0; cx.notify(); });
    this.input.on("submit", () => this.go(this.items()[this.at]));
    this.handle = cx.focus_handle();
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
  }

  close() { closeOverlay(props()?.overlay); }

  // The key bound to an action, as the person's keys.json has it.
  key(action) {
    const mac = window()?.platform === "macos";
    const names = mac ? { cmd: "⌘", ctrl: "⌃", shift: "⇧", alt: "⌥" } : { cmd: "Win+", ctrl: "Ctrl+", shift: "Shift+", alt: "Alt+" };
    const bound = keys().filter((k) => k.action === action);
    const hit = bound.find((k) => k.section.startsWith("layout:")) ?? bound[0];
    return hit ? hit.keys.split("-").map((p) => names[p] ?? p.toUpperCase()).join("") : null;
  }

  items() {
    const at = shared("factory.here") ?? {}, root = layout(), panel = find(root, "panel"), shown = panel && !panel.hidden ? find(root, "panel-body")?.active : null;
    const own = (id, label, icon, words, action) => ({ id, label, icon, words, key: this.key(action), run: () => run(action) });
    const actions = [
      ...(at.folder ? [{ ...own("terminal", "Open terminal", I("terminal"), "new shell here folder workspace", "factory-status.terminal"), note: at.folder.split("/").pop() }] : []),
      own("files", shown === "files" ? "Hide files" : "Show files", "mods/files/file.svg", "toggle pane panel", "factory-status.files"),
      ...(at.repo ? [own("changes", shown === "changes" ? "Hide changes" : "Show changes", I("git-compare"), "toggle pane panel git diff", "factory-status.changes")] : []),
      own("factory", "Open factory", "mods/factory-status/board.svg", "board tasks agents", "factory-status.factory"),
      own("settings", "Settings", I("settings"), "preferences", "app.settings"),
    ];
    const projects = spaces().map((s) => ({ id: `project-${s.id}`, project: true, label: s.name, icon: I("folder"), words: "go to project", status: s.status, note: s.active ? "current" : s.machine ?? null,
      run: () => {
        run("space.select", { id: s.id });
        if (find(layout(), "main-stack")) run("layout.select", { stack: "main-stack", child: "work" });
      } }));
    return search([...actions, ...projects], this.input.value() ?? "");
  }

  go(item) {
    if (!item) return;
    this.close();
    item.run();
  }

  render() {
    const t = theme(), items = this.items();
    this.at = Math.max(0, Math.min(this.at, items.length - 1));
    this.from = windowStart(this.at, items.length, ROWS, this.from);
    const row = (x, i) => h_flex().id(`cmd-${x.id}`).h(34).px(10).gap(10).flex_none().items_center().rounded(7).text_size(13).cursor_pointer()
      .text_color(i === this.at ? t.foreground : t.muted).when(i === this.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(() => this.go(x))
      .child(svg(x.icon).size(14).flex_none().text_color(t.dim))
      .child(div().flex_1().min_w(0).truncate().child(x.label))
      .when(Boolean(t[x.status]), (el) => el.child(div().size(6).flex_none().rounded_full().bg(t[x.status])))
      .when(Boolean(x.note), (el) => el.child(div().flex_none().max_w(200).truncate().text_size(11.5).text_color(t.dim).child(x.note)))
      .when(Boolean(x.key), (el) => el.child(div().flex_none().font_family("Geist Mono").text_size(11).text_color(t.dim).child(x.key)));
    const drawn = [];
    items.slice(this.from, this.from + ROWS).forEach((x, n) => {
      const i = this.from + n;
      if (x.project && (n === 0 || !items[i - 1].project)) drawn.push(div().flex_none().px(10).pt(n ? 10 : 2).pb(4).text_size(10.5).font_medium().text_color(t.dim).child("GO TO PROJECT"));
      drawn.push(row(x, i));
    });
    return v_flex().id("factory-palette").track_focus(this.handle).w_full().min_h(0).p(10).gap(8).bg(t.popover)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); return this.close(); }
        if (!items.length || !["down", "up"].includes(e.key)) return;
        this.at = (this.at + (e.key === "down" ? 1 : items.length - 1)) % items.length;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(8).border_1().border_color(t.input).bg(t.background)
        .child(svg(I("search")).size(14).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground)))
      .child(v_flex().w_full().min_h(0).gap(1).children(drawn)
        .when(!items.length, (el) => el.child(div().px(10).py(8).text_size(13).text_color(t.dim).child("Nothing matches"))));
  }
}
