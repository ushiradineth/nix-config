// The factory sidebar: the window's top row, its fixed actions, the projects
// (spaces) with their agents, sub-agents and plain terminals, and the footer.
// The layout places three copies of this mod: part "head", "nav" and "foot";
// a fourth part, "list", holds the projects.
//
// Clicks: a project selects its space, an agent or terminal its tab and shows
// the work area, a sub-agent takes its manager's place there. The flower goes back to the home screen.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, agents, terminals, setAgentOrder, panes, machines, run, openOverlay, theme, layout, window, home, props, shared, setShared, nextCommand, updates, settings, exec, notify } from "herdr";
import { here, showAgent } from "./where.js";

const I = (name) => `mods/workspace-chrome/${name}.svg`;
const RAIL_ICON_SIZE = 18;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The rail goes by the sidebar's width, so dragging its edge narrows it too.
const rail = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 208;
const stack = () => find(layout(), "main-stack");

function showWork() {
  if (stack()?.active !== "work") run("layout.select", { stack: "main-stack", child: "work" });
}
// Return to the last expanded width after the icon rail.
function toggleRail() {
  if (rail()) {
    const width = shared("factory.rail.width");
    run("layout.resize", { id: "sidebar", px: typeof width === "number" && width >= 208 ? width : 268 });
  } else {
    setShared("factory.rail.width", find(layout(), "sidebar")?.size?.px ?? 268);
    run("layout.resize", { id: "sidebar", px: window()?.platform === "macos" ? 76 : 44 });
  }
}

function showHome() {
  if (stack()?.active !== "home") run("layout.select", { stack: "main-stack", child: "home" });
}

// A session's name: what someone called it, else what runs in it ("OpenCode"),
// else its number.
const strip = (text) => (text ?? "").replace(/^[^\p{L}\p{N}~/]+/u, "").trim();

function sessionName(tab, pane) {
  if (tab.named) return tab.name;
  if (pane?.program?.shell) return tab.name;
  const title = strip(pane?.title);
  const program = pane?.program?.name;
  if (title && title !== program && !/^[~/]|^[A-Za-z]:\\/.test(title)) return title;
  return tab.name;
}

export default class FactorySidebar extends View {
  init(_props, cx) {
    const part = props()?.part ?? "list";
    if (part === "list") {
      let folded;
      try { folded = JSON.parse(localStorage.getItem("factory.folded.projects")); } catch {}
      this.folded = new Set(Array.isArray(folded) ? folded : []);
      this.pressed = null;
      this.over = null;
      this.hovered = null;
      cx.timer.every(60000, (cx) => { if (!rail()) cx.notify(); });
    }
    // The status bar forwards toggle requests to the head while it is visible.
    if (part === "head") {
      cx.spawn(async (cx) => {
        for (;;) {
          try {
            const command = await nextCommand();
            if (command === "toggle") toggleRail();
          } catch {
            return;
          }
          cx.notify();
        }
      });
    }
  }

  // This mod's own icons.
  m(name) {
    return `mods/factory-sidebar/${name}.svg`;
  }
  fold(id, cx) {
    if (this.folded.has(id)) this.folded.delete(id);
    else this.folded.add(id);
    localStorage.setItem("factory.folded.projects", JSON.stringify([...this.folded]));
    if (cx) cx.notify();
  }

  // A nav row: an icon and a label, with something on the right.
  nav(t, id, icon, label, action, right, on) {
    return h_flex()
      .id(id)
      .h(30)
      .flex_none()
      .px(8)
      .gap(10)
      .rounded(7)
      .items_center()
      .text_size(13)
      .text_color(on ? t.foreground : t.muted)
      .when(on, (el) => el.bg(t.selected))
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(action)
      .child(svg(icon).size(15).flex_none().text_color(on ? t.foreground : t.dim))
      .child(div().flex_1().min_w(0).truncate().child(label))
      .when(Boolean(right), (el) => el.child(right));
  }

  section(t, label, id, action, right) {
    const open = !this.folded.has(id);
    return h_flex()
      .id(`sec-${id}`)
      .h(30)
      .flex_none()
      .px(8)
      .pt(8)
      .gap(6)
      .items_center()
      .text_size(10.5)
      .font_medium()
      .text_color(t.dim)
      .when(Boolean(action), (el) => el.cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); action(cx); }))
      .child(div().flex_1().truncate().child(label.toUpperCase()))
      .when(Boolean(right), (el) => el.child(right))
      .when(Boolean(action), (el) => el.child(svg(I(open ? "chevron-down" : "chevron-right")).size(11).flex_none()));
  }

  head(t, compact) {
    const w = window();
    // On the rail the window buttons own the top row: leave it to them.
    if (compact) return v_flex().size_full().bg(t.chrome);
    const lights = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen;
    // Native window buttons stay the same size when Herdr zoom changes.
    const left = lights ? ((layout()?.traffic_lights?.[0] ?? 12) + 64) / settings().zoom : 12;
    const icon = (id, name, action, tip) => div()
      .id(id)
      .size(26)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(6)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(action)
      .child(svg(name).size(15));
    return h_flex()
      .size_full()
      .items_center()
      .gap(4)
      .pl(left)
      .pr(10)
      .child(div()
        .id("factory-sidebar-toggle")
        .size(26)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(7)
        .cursor_pointer()
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Collapse the sidebar")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(toggleRail)
        .child(svg(I("sidebar")).size(16)))
      .child(div().flex_1())
      .child(icon("factory-prev", I("chevron-left"), () => run("space.prev"), "Previous factory"))
      .child(icon("factory-next", I("chevron-right"), () => run("space.next"), "Next factory"))
      .when(Boolean(w?.buttons), (el) => el
        .child(icon("factory-minimize", "mods/tabs/win-min.svg", () => run("window.minimize"), "Minimize"))
        .child(icon("factory-maximize", w.maximized ? "mods/tabs/win-restore.svg" : "mods/tabs/win-max.svg",
          () => run("window.maximize"), w.maximized ? "Restore" : "Maximize"))
        .child(icon("factory-close-window", "mods/tabs/win-close.svg", () => run("window.close"), "Close window")));
  }

  navPart(t, compact) {
    const atHome = stack()?.active === "home", onBoard = stack()?.active === "factory";
    // Jiyu oversees every factory, so the row sits above them. A click starts Jiyu if needed.
    const jiyu = this.jiyu(), withJiyu = Boolean(jiyu) && !atHome && !onBoard && here().terminal === jiyu.address;
    const openJiyu = () => (jiyu ? (showAgent(jiyu.address), showWork()) : exec(`${home()}/.local/bin/factory`, ["jiyu"], { timeout: 120000 })
      .then((r) => { if (r.code !== 0) throw new Error(r.stderr || r.stdout); }).catch((e) => notify({ title: "Couldn't start Jiyu", body: String(e?.message ?? e).trim().slice(0, 200), level: "warning" })));
    const dot = jiyu?.status ? div().flex_none().size(6).rounded_full().bg(t[jiyu.status] ?? t.dim) : null;
    const board = () => { if (!onBoard) run("layout.select", { stack: "main-stack", child: "factory" }); };
    // Questions and stuck agents; the status bar reads them from the factory.
    const status = new Map(terminals().filter((x) => x.state === "live").map((x) => [x.address, x.status]));
    const waiting = (shared("factory.status")?.waits ?? []).filter((x) => x === null || ["blocked", "error"].includes(status.get(x))).length;
    const more = () => run("mod.open", { name: "factory-more" });
    if (compact) {
      const cell = (id, name, action, tip, tone) => div()
        .id(id)
        .w(32)
        .h(28)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(7)
        .text_color(tone ?? t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(tip)
        .on_click(action)
        .child(svg(name).size(RAIL_ICON_SIZE));
      return v_flex().size_full().items_center().pt(2).gap(2)
        .child(cell("factory-home", this.m("house"), showHome, "Home", atHome ? t.foreground : undefined))
        .child(cell("factory-jiyu", this.m("jiyu"), openJiyu, "Jiyu", withJiyu ? t.foreground : jiyu?.status === "blocked" ? t.blocked : undefined))
        .child(cell("factory-board", this.m("board"), board, waiting ? `Factory · ${waiting} waiting for you` : "Factory", waiting ? t.blocked : onBoard ? t.foreground : undefined))
        .child(cell("factory-more", I("layers"), more, "More"));
    }
    return v_flex().size_full().pt(2).gap(1)
      .child(this.nav(t, "factory-home", this.m("house"), "Home", showHome, null, atHome))
      .child(this.nav(t, "factory-jiyu", this.m("jiyu"), "Jiyu", openJiyu, dot, withJiyu))
      .child(this.nav(t, "factory-board", this.m("board"), "Factory", board, waiting ? div().flex_none().font_family("Geist Mono").text_size(10.5).text_color(t.blocked).child(String(waiting)) : null, onBoard))
      .child(this.nav(t, "factory-more", I("layers"), "More", more));
  }


  // A project's colour, shared with Herdr's own lists so every view agrees.
  colors() {
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const kept = { ...(shared("space.colors") ?? {}) };
    const list = spaces();
    const ids = new Set(list.map((p) => p.id));
    let changed = false;
    for (const id of Object.keys(kept)) if (!ids.has(id)) { delete kept[id]; changed = true; }
    for (const space of list) {
      if (kept[space.id]) continue;
      const uses = (c) => Object.values(kept).filter((v) => v === c).length;
      kept[space.id] = palette.reduce((best, c) => (uses(c) < uses(best) ? c : best));
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    return kept;
  }

  jiyu() {
    const address = shared("factory.status")?.jiyu?.terminal;
    return address ? terminals().find((x) => x.address === address && x.state === "live") ?? null : null;
  }

  // The spaces to list: Jiyu has a row of its own above them.
  listed() {
    const space = shared("factory.status")?.jiyu?.space;
    return spaces().filter((s) => s.id !== space);
  }

  // A factory project's logo, once its manager set one.
  logo(space) {
    return shared("factory.status")?.logos?.[space.id] ?? null;
  }

  mark(t, space, colors) {
    const name = colors[space.id], logo = this.logo(space);
    if (logo) return image(logo).size(18).flex_none().rounded(4);
    return h_flex()
      .size(18)
      .flex_none()
      .rounded(5)
      .items_center()
      .justify_center()
      .text_size(10.5)
      .font_bold()
      .text_color(t.solid_foreground)
      .bg(t[name] ?? t.dim)
      .child([...space.name][0]?.toUpperCase() ?? "?");
  }

  projects(t, compact) {
    const list = this.listed();
    if (compact) {
      return v_flex().w_full().items_center().gap(3).pt(6)
        .children(list.map((s) => div()
          .id(`ws-${s.id}`)
          .relative()
          .size(26)
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .rounded(7)
          .text_size(11.5)
          .font_semibold()
          .text_color(s.active ? t.foreground : t.muted)
          .when(s.active, (el) => el.bg(t.selected))
          .hover((s2) => s2.bg(t.hover))
          .tooltip(s.name)
          .on_click(() => { run("space.select", { id: s.id }); showWork(); })
          .child(this.logo(s) ? image(this.logo(s)).size(18).rounded(4) : [...s.name][0]?.toUpperCase() ?? "?")
          .when(Boolean(s.status), (s2) => s2.child(div().absolute().right(4).bottom(4).size(5).rounded_full().bg(t[s.status] ?? t.dim)))));
    }
    const colors = this.colors();
    // Next and previous agent go down the list as shown.
    setAgentOrder(list.flatMap((space) => (space.tabs ?? []).flatMap((tab) => agents().filter((a) => a.tab === tab.id).map((a) => a.address))));
    const pressedIndex = list.findIndex((space) => space.id === this.pressed);
    const unavailable = new Set(machines().filter((machine) => machine.layout === "unavailable").map((machine) => machine.name));
    return v_flex()
      .child(this.section(t, "Factories", "projects", null,
        h_flex().flex_none().gap(2).items_center()
          .child(div().id("ws-new").size(20).flex_none().flex().items_center().justify_center().rounded(5)
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("New factory")
          .on_click((_e, cx) => { cx.stop_propagation(); setShared("factory.creating", true); run("layout.select", { stack: "main-stack", child: "factory" }); run("factory-board.focus"); })
          .child(svg(I("plus")).size(13)))))
      .children(list.flatMap((space, i) => {
        const rows = this.inside(t, space), folded = this.folded.has(space.id);
        const hovered = this.hovered === space.id;
        const branch = space.branch && space.branch !== "main" && space.branch !== "master" ? space.branch : null;
        const head = h_flex()
          .id(`ws-${space.id}`)
          .relative()
          .h(30)
          .flex_none()
          .px(8)
          .gap(9)
          .rounded(6)
          .items_center()
          .text_size(13)
          .text_color(space.active ? t.foreground : t.muted)
          .when(space.active && (folded || !rows.length), (el) => el.bg(t.selected))
          .when(!space.active || !folded, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .cursor_pointer()
          .when(this.pressed === space.id && this.over !== space.id, (el) => el.opacity(0.5))
          .when(this.pressed !== null && this.over === space.id && this.pressed !== space.id, (el) => el.child(
            div().absolute().left(0).right(0).h(2).bg(t.accent)
              .when(pressedIndex < i, (line) => line.bottom(0))
              .when(pressedIndex > i, (line) => line.top(0))))
          .on_hover((over, cx) => {
            const next = over ? space.id : null;
            if (this.hovered !== next) { this.hovered = next; cx.notify(); }
          })
          .on_mouse_down("left", () => { this.pressed = space.id; this.over = space.id; })
          .on_mouse_move((_e, cx) => {
            if (this.pressed === null) return;
            const source = list.find((item) => item.id === this.pressed);
            const over = source?.machine === space.machine ? space.id : null;
            if (this.over === over) return;
            this.over = over;
            cx.notify();
          })
          .on_mouse_up("left", (_e, cx) => {
            const from = this.pressed;
            const to = this.over;
            this.pressed = null;
            this.over = null;
            if (from && to === space.id && from !== to && list.find((item) => item.id === from)?.machine === space.machine) {
              run("space.move", { id: from, index: spaces().findIndex((s) => s.id === space.id) + 1 });
            } else if (from === space.id) {
              run("space.select", { id: space.id });
              showWork();
            }
            cx.notify();
          })
          .on_mouse_down("right", () => openOverlay({ mod: "menu", kind: "popup", width: 220, height: 300, props: { tab: "space", target: { id: space.id } } }))
          .child(this.mark(t, space, colors))
          .child(div().flex_1().min_w(0).truncate().child(space.name))
          .when(Boolean(space.machine), (el) => el.child(h_flex().flex_none().gap(4).items_center()
            .child(div().font_family("Geist Mono").text_size(10).text_color(t.dim).max_w(64).truncate().child(space.machine))
            .when(unavailable.has(space.machine),
              (off) => off.tooltip(`${space.machine} is not answering`).child(div().size(5).rounded_full().bg(t.blocked)))))
          .when(Boolean(branch), (el) => el.child(h_flex().flex_none().gap(3).items_center()
            .child(svg(I("branch")).size(10).flex_none().text_color(t.dim))
            .child(div().font_family("Geist Mono").text_size(10).text_color(t.dim).max_w(88).truncate().child(branch))))
          .when(Boolean(space.status) && (folded || !rows.length), (el) => el.child(space.status === "working"
            ? div().size(5).rounded_full().flex_none().bg(t.working).loop("opacity", { from: 0.35, to: 1, period: 1300 })
            : div().size(5).rounded_full().flex_none().bg(t[space.status] ?? t.dim)))
          .when(hovered && rows.length > 0, (el) => el.child(this.action(t, `fold-${space.id}`, I(folded ? "chevron-right" : "chevron-down"), folded ? "Show what runs here" : "Hide what runs here", (cx) => this.fold(space.id, cx))));
        return folded ? [head] : [head, ...rows];
      }));
  }

  // A small button at the end of a row.
  action(t, id, icon, label, onClick) {
    return div().id(id).size(16).flex_none().flex().items_center().justify_center().rounded(4).text_color(t.dim)
      .hover((s) => s.bg(t.raised).text_color(t.foreground)).tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(svg(icon).size(10));
  }

  // One thing running in a project: an agent, a sub-agent or a plain terminal. `tab` gives it the tab's actions.
  row(t, { id, name, model, program, status, depth = 1, on, quiet, tab, space, onClick }) {
    // The dot says working or finished; only what needs the person gets a word, in place of the model.
    const word = { blocked: "needs you", error: "error" }[status], hovered = this.hovered === id, acts = Boolean(tab) && hovered;
    const note = (text) => div().flex_none().font_family("Geist Mono").text_size(10.5).text_color(t.dim).child(text);
    return h_flex().id(id).h(28).flex_none().pl(4 + depth * 16).pr(8).gap(8).rounded(7).items_center().text_size(depth > 1 ? 12.5 : 13).cursor_pointer()
      .text_color(on ? t.foreground : quiet ? t.dim : t.muted).when(on, (el) => el.bg(t.selected)).when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_hover((over, cx) => {
        const next = over ? id : null;
        if (this.hovered !== next) { this.hovered = next; cx.notify(); }
      })
      .on_click(onClick)
      .when(Boolean(tab), (el) => el
        .on_mouse_down("left", (e) => { if (e.click_count === 2) run("tab.rename", { id: tab.id }); })
        .on_mouse_down("right", () => openOverlay({ mod: "menu", kind: "popup", width: 220, height: 320, props: { tab: "tab", target: { id: tab.id, space: space.id } } })))
      .child(div().id(`dot-${id}`).w(12).flex_none().flex().items_center().tooltip({ blocked: "Needs you", done: "Finished its turn" }[status] ?? status ?? "Idle").child(status === "working"
        ? div().size(6).rounded_full().bg(t.working).loop("opacity", { from: 0.35, to: 1, period: 1300 })
        : div().size(5).rounded_full().bg(t[status] ?? t.input)))
      // Whose agent it is: Claude, Codex (OpenAI) and so on; a plain terminal shows its program.
      .when(Boolean(program?.icon), (el) => el.child(div().id(`logo-${id}`).size(13).flex_none().tooltip(program.name)
        .child(program.tint ? svg(program.icon).size(13).text_color(t.muted) : image(program.icon).size(13))))
      .child(div().flex_1().min_w(0).truncate().child(name))
      .when(!acts && !word && Boolean(model), (el) => el.child(note(model)))
      .when(acts, (el) => el
        .child(this.action(t, `settle-${id}`, I(tab.settled ? "chevron-left" : "archive"), tab.settled ? "Bring back" : "Put away, still running", () => run(tab.settled ? "tab.unsettle" : "tab.settle", { id: tab.id })))
        .child(this.action(t, `close-${id}`, "mods/pane/close.svg", "Close", () => run("tab.close", { id: tab.id }))))
      .when(!acts && Boolean(word), (el) => el.child(note(word).text_color(status === "blocked" ? t.blocked : t.error ?? t.blocked)));
  }

  // What runs in a project: its tabs' agents with their sub-agents, and its plain terminals.
  inside(t, space) {
    const all = terminals().filter((x) => x.state === "live"), tops = agents(), current = here().terminal;
    const known = new Set(tops.map((a) => a.address)), models = shared("factory.status")?.models ?? {};
    const under = (parent, depth) => all.filter((x) => x.parent === parent.address && !known.has(x.address)).flatMap((x) => {
      // Factory names are "<project>-<task>", with "-r" for the task's reviewer.
      const folder = parent.cwd?.split("/").pop();
      let name = x.name || x.program?.name || x.address;
      if (folder && name.startsWith(`${folder}-`)) name = name.slice(folder.length + 1).replace(/-r$/, " · review");
      return [this.row(t, { id: `agent-${x.address}`, name, model: models[x.address], program: x.program, status: x.status, depth, on: x.address === current, onClick: () => showAgent(x.address) }), ...(depth < 6 ? under(x, depth + 1) : [])];
    });
    const show = (tab) => { run("space.select", { id: space.id }); run("tab.select", { id: tab.id }); showWork(); };
    const ofTab = (tab, quiet) => {
      const mine = tops.filter((a) => a.tab === tab.id), inTab = panes().filter((p) => p.tab === tab.id && p.terminal);
      const shown = tab.active && space.active;
      const children = (address) => under(all.find((x) => x.address === address) ?? { address }, 2);
      // A tab with one agent is that agent; its other panes don't need a row.
      if (mine.length < 2) {
        const agent = mine[0];
        return [this.row(t, { id: `tab-${tab.id}`, name: sessionName(tab, inTab.find((p) => p.terminal === agent?.address) ?? inTab[0]), model: models[agent?.address], program: agent?.program ?? inTab[0]?.program, status: tab.status, tab, space, quiet,
          on: shown && (inTab.some((p) => p.terminal === current) || !current), onClick: () => (agent ? showAgent(agent.address) : show(tab)) }), ...inTab.flatMap((p) => children(p.terminal))];
      }
      return [...mine.flatMap((a) => [this.row(t, { id: `agent-${a.address}`, name: a.pane_name || strip(a.title) || a.program?.name || a.address, model: models[a.address], program: a.program, status: a.status, quiet, space,
        on: shown && a.address === current, onClick: () => showAgent(a.address) }), ...children(a.address)]),
        ...inTab.filter((p) => !mine.some((a) => a.address === p.terminal)).flatMap((p) => children(p.terminal))];
    };
    const away = (tab) => tab.settled && !(tab.active && space.active) && tab.status !== "blocked" && tab.status !== "done";
    const tabs = space.tabs ?? [], put = tabs.filter(away), key = `away:${space.id}`, open = this.folded.has(key);
    return [...tabs.filter((tab) => !away(tab)).flatMap((tab) => ofTab(tab, false)),
      ...(put.length ? [this.row(t, { id: key, name: `${open ? "Hide" : "Show"} ${put.length} put away`, quiet: true, onClick: (_e, cx) => this.fold(key, cx) })] : []),
      ...(open ? put.flatMap((tab) => ofTab(tab, true)) : [])];
  }

  foot(t, compact) {
    const name = home().split(/[\\/]/).filter(Boolean).pop() ?? "you";
    const needing = agents().filter((a) => a.status === "blocked" || a.status === "done").length;
    // The person's picture opens the settings; its dot says an app update is ready.
    const avatar = (size) => div().relative().size(size).flex_none()
      .child(image("mods/factory-sidebar/avatar.png").size(size).rounded_full())
      .when(Boolean(updates()?.app?.ready), (el) => el.child(div().absolute().top(0).right(0).size(6).rounded_full().bg(t.accent)));
    const settingsButton = (el) => el.id("factory-settings").items_center().cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Settings").on_click(() => run("app.settings"));
    if (compact) {
      const unfold = div()
        .id("factory-unfold")
        .size(26)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(6)
        .text_size(RAIL_ICON_SIZE)
        .text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Show the sidebar")
        .on_click(toggleRail)
        .child("»");
      return v_flex().size_full().items_center().justify_center().gap(2).pb(4)
        .child(unfold)
        .child(settingsButton(h_flex().size(28).flex_none().justify_center().rounded_full()).child(avatar(22)));
    }
    const machine = spaces().find((s) => s.active)?.machine;
    // The row is as tall as the status bar, so both read as one line across the window.
    return v_flex().size_full().justify_end().child(h_flex().w_full().h(find(layout(), "status")?.size?.px ?? 36).flex_none().items_center().gap(8).pl(7).pr(12)
      .child(settingsButton(h_flex().h(26).min_w(0).pl(3).pr(10).gap(8).rounded_full().font_family("Geist Mono").text_size(10.5).text_color(t.muted))
        .child(avatar(20))
        .child(div().min_w(0).truncate().child(name)))
      .when(needing > 0, (el) => el.child(div().size(6).flex_none().rounded_full().bg(t.accent)))
      .child(div().flex_1())
      .child(h_flex().id("factory-machine").min_w(0).gap(6).items_center().font_family("Geist Mono").text_size(10.5).text_color(t.dim).tooltip("Where this project runs")
        .child(svg(I(machine ? "server" : "monitor")).size(12).flex_none())
        .child(div().min_w(0).truncate().child(machine ?? "This computer"))));
  }

  render() {
    const t = theme();
    const compact = rail();
    const part = props()?.part ?? "list";
    if (part === "head") return v_flex().size_full().bg(t.chrome).child(this.head(t, compact));
    if (part === "nav") return v_flex().size_full().bg(t.chrome).px(compact ? 0 : 8).child(this.navPart(t, compact));
    if (part === "foot") return v_flex().size_full().bg(t.chrome).child(this.foot(t, compact));
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .px(compact ? 0 : 8)
      .pb(8)
      .child(v_flex()
        .id("factory-sidebar-scroll")
        .flex_1()
        .min_h(0)
        .on_mouse_up("left", (_e, cx) => {
          if (this.pressed === null) return;
          this.pressed = null;
          this.over = null;
          cx.notify();
        })
        .overflow_y_scrollbar()
        .child(this.projects(t, compact)));
  }
}
