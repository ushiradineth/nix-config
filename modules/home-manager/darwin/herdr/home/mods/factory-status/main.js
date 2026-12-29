// The bottom line: the shown agent's branch, a terminal in its folder, its pull
// request and the side panels. Quiet enough to read as a footnote. It also reads
// the factory's state for the sidebar (shared "factory.status").

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, spaces, panes, theme, run, layout, readTextFile, writeTextFile, layoutOptions, nextCommand, terminals, shared, setShared, exec, home, notify, watchFolder, focused } from "herdr";
import { here, track, docs, closeDoc, showTerminal, showAgent, leave } from "./where.js";
import { prButton } from "./lib/remote.js";
import { ACCENTS, withAccent } from "./lib/accent.js";

const I = (name) => `mods/workspace-chrome/${name}.svg`;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class FactoryStatus extends View {
  init(_props, cx) {
    if (checking()) return;
    this.loadFactory(cx);
    cx.timer.every(10000, (cx) => this.loadRepo(cx));
    cx.timer.every(30000, (cx) => this.loadFactory(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        try { await watchFolder(`${home()}/.local/state/factory`); } catch { return; }
        this.loadFactory(cx);
      }
    });
    // Herdr delivers commands only to visible mods, so listen outside the sidebar.
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand().catch(() => null);
        if (command === null) return;
        // Cmd-W closes a page or file on show, then a sub-agent; only the terminal in front closes the session.
        if (command === "close") {
          const shows = find(layout(), "main-stack")?.active;
          if (shows === "viewer") closeDoc();
          else if (shows !== "work") showTerminal();
          else if (focused()?.shown) leave();
          else run("tab.close");
        }
        if (command === "files" || command === "changes") this.togglePanel(command);
        if (command === "terminal") this.openTerminal();
        if (command === "home") this.openHome();
        if (command === "factory") {
          if (find(layout(), "main-stack")?.active === "factory") showTerminal();
          else run("layout.select", { stack: "main-stack", child: "factory" });
        }
        if (command !== "toggle-sidebar") continue;
        if (find(layout(), "sidebar")?.hidden) {
          run("layout.show", { id: "sidebar" });
        } else {
          run("factory-sidebar.toggle");
        }
      }
    });
  }

  // Home is Jiyu's own space: the terminal with the dashboard beside it. Starts Jiyu if needed.
  openHome() {
    const jiyu = shared("factory.status")?.jiyu?.terminal;
    if (jiyu && terminals().some((x) => x.address === jiyu && x.state === "live")) {
      const pane = panes().find((p) => p.terminal === jiyu), zoomed = pane && panes().some((p) => p.tab === pane.tab && p.zoomed);
      showAgent(jiyu);
      // An open conversation zooms the dashboard, and the zoom follows the focus. Home shows both.
      if (zoomed) run("pane.zoom", { pane: pane.pane });
      // The dashboard comes back if someone closed it.
      if (pane && !panes().some((p) => p.tab === pane.tab && p.mod === "factory-home")) {
        run("pane.split", { direction: "right", pane: pane.pane, mod: "factory-home", props: {} });
        run("pane.focus", { terminal: jiyu });
      }
      return;
    }
    if (this.startingJiyu) return;
    this.startingJiyu = true;
    exec(`${home()}/.local/bin/factory`, ["jiyu"], { timeout: 120000 })
      .then((r) => { if (r.code !== 0) throw new Error(r.stderr || r.stdout); showTerminal(); })
      .catch((e) => notify({ title: "Couldn't start Jiyu", body: String(e?.message ?? e).trim().slice(0, 200), level: "warning" }))
      .finally(() => { this.startingJiyu = false; });
  }

  // Shows a side panel, or hides it when it is the one on show.
  togglePanel(id) {
    const root = layout(), open = !find(root, "panel")?.hidden && find(root, "panel-body")?.active === id;
    if (open) return run("layout.hide", { id: "panel" });
    if (id === "changes" && !this.isRepo) return notify({ title: "No changes to show", body: "This folder is not a git repository." });
    run("layout.select", { stack: "panel-body", child: id });
    run("layout.show", { id: "panel" });
  }

  // The shown agent's workspace, else the folder it works in.
  folder() {
    return spaces().some((s) => s.active) ? this.repo?.root ?? here().cwd : null;
  }

  openTerminal() {
    const folder = this.folder(), space = spaces().find((s) => s.active);
    if (!folder) return notify({ title: "No folder to open a terminal in" });
    run("tab.new", { space: space.id, folder, name: folder.split("/").pop() || folder });
    if (find(layout(), "main-stack")?.active !== "work") showTerminal();
  }

  // A side panel: the same switch the tab bar offers, as a quiet word here.
  panel(t, id, label, icon, open, active) {
    return h_flex()
      .id(`status-${id}`)
      .h_full()
      .px(8)
      .gap(5)
      .flex_none()
      .items_center()
      .font_family("Geist Mono")
      .text_size(10.5)
      .text_color(open && active ? t.foreground : t.dim)
      .when(open && active, (el) => el.bg(t.selected))
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(`${label} panel`)
      .on_click(() => this.togglePanel(id))
      .child(svg(icon).size(12).flex_none().text_color(t.dim))
      .child(div().child(label));
  }

  // Questions from managers and agents that need the person, for the Home button.
  loadFactory(cx) {
    cx.spawn(async (cx) => {
      const r = await exec(`${home()}/.local/bin/factory`, ["status", "--all"], { timeout: 20000 }).catch(() => null);
      if (r?.code !== 0) return;
      this.projects = JSON.parse(r.stdout);
      // What the sidebar shows: who waits for the person, and the role or model behind each agent.
      const { roles = {}, sectors = {} } = await readTextFile(`${home()}/.config/factory/config.json`).then((x) => JSON.parse(x), () => ({}));
      const models = {}, waits = [], logos = {}, sector = {}, questions = [];
      for (const p of this.projects) {
        if (p.sector && p.manager?.space) sector[p.manager.space] = p.sector;
        if (p.logo && p.manager?.space) logos[p.manager.space] = p.logo;
        for (const m of [{ ...p.manager, question: p.question }, ...(p.managers ?? [])]) {
          if (m.terminal) { models[m.terminal] = roles.manager?.model; waits.push(m.terminal); }
          if (!m.question || m.question.with === "jiyu") continue; // Jiyu's to settle first
          waits.push(null);
          questions.push({ key: m.id ? `${p.project}/${m.id}` : p.project, who: m.id ? `${p.project}'s ${m.title}` : p.project, ...m.question });
        }
        for (const m of [{ id: "manager", ...p.manager, question: p.question }, ...(p.managers ?? [])]) {
          const last = p.chat?.findLast((x) => x.manager === m.id), title = m.title ?? "Manager", of = `${p.project[0].toUpperCase()}${p.project.slice(1)}'s `;
          if (last?.by === "manager" && last.at !== m.question?.at) questions.push({ key: `chat/${p.project}/${m.id}`, title: `${title.toLowerCase().includes(p.project.toLowerCase()) ? "" : of}${title} wrote to you`, text: last.text, at: last.at });
        }
        for (const x of p.tasks) {
          if (x.terminal) models[x.terminal] = x.model ?? x.role;
          if (x.reviewer) models[x.reviewer] = roles.reviewer?.model;
          const by = x.status === "review" ? x.reviewer : x.status === "working" ? x.terminal : null;
          if (by) waits.push(by);
        }
      }
      const page = await readTextFile(`${home()}/.local/state/factory/home.json`).then(JSON.parse, () => null);
      for (const x of page?.issues.map((x) => ({ ...x, name: x.text.replace(/`\/[^`\n]+\.(?:png|jpe?g|gif|webp)`|\/\S+\/factory\/images\/\d+\.png/gi, "[Image]").split("\n").find((line) => line.trim() && !/^\/.+\.(png|jpe?g|gif|webp)$/i.test(line)) ?? "Picture" })) ?? []) {
        const last = x.thread.findLast((m) => m.by === "jiyu" && !m.event);
        if (last && !x.hold && (x.status === "review" || x.needs)) questions.push({ key: `issue/${x.id}`, title: x.status === "review" ? "Jiyu needs your call" : "Jiyu needs you", text: x.name, at: last.at });
      }
      const jiyu = await readTextFile(`${home()}/.local/state/factory/jiyu.json`).then(JSON.parse, () => null);
      const next = { models, waits, logos, sectors, sector, jiyu: jiyu && { terminal: jiyu.terminal, space: jiyu.space } };
      if (JSON.stringify(next) !== JSON.stringify(shared("factory.status"))) setShared("factory.status", next);
      const asked = shared("factory.asked") ?? {};
      for (const q of questions) {
        if (asked[q.key] === q.at) continue;
        setShared("factory.asked", { ...shared("factory.asked"), [q.key]: q.at });
        notify({ title: q.title ?? `${q.who} has a question`, body: q.text.slice(0, 200), level: "warning", action: { name: "factory-status.home" } });
      }
      cx.notify();
    });
  }

  // The shown agent's branch and pull request, read again every 10 seconds (GitHub every 2 minutes).
  loadRepo(cx) {
    const h = here(), key = JSON.stringify([h.on, h.cwd]);
    if (this.repo?.key !== key) this.repo = { key };
    const repo = this.repo;
    if (!h.cwd || repo.loading) return;
    repo.loading = true;
    cx.spawn(async (cx) => {
      try {
        const git = async (...args) => { const r = await exec("git", args, { cwd: h.cwd, on: h.on, timeout: 20000 }); return r.code === 0 ? r.stdout.trim() : null; };
        const [top, name, head, remote, origin] = await Promise.all([exec("git", ["rev-parse", "--show-toplevel"], { cwd: h.cwd, on: h.on, timeout: 20000 }), git("branch", "--show-current"),
          git("rev-parse", "--short", "HEAD"), git("remote", "get-url", "origin"), git("symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD")]);
        const root = top.code === 0 ? top.stdout.trim() : null;
        // Outside a repository there is no Changes: its button goes, and so does its panel if it is open.
        if (this.repo === repo) {
          this.isRepo = Boolean(root);
          const tree = layout();
          if (!root && /not a git repository/i.test(top.stderr) && !find(tree, "panel")?.hidden && find(tree, "panel-body")?.active === "changes"
            && JSON.stringify([here().on, here().cwd]) === key) run("layout.hide", { id: "panel" });
        }
        const base = origin?.replace(/^origin\//, "") ?? null;
        const pushed = Boolean(name && remote && await git("rev-parse", "-q", "--verify", `refs/remotes/origin/${name}`));
        const asked = JSON.stringify([name, remote, pushed]);
        let gh = repo.asked === asked ? repo.gh : null;
        if (/github\.com/i.test(remote ?? "") && name && name !== base && !(gh && Date.now() - repo.at < 120000)) {
          gh = await exec("gh", ["pr", "view", "--json", "number,state,url"], { cwd: h.cwd, on: h.on, timeout: 20000 }).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
          repo.at = Date.now();
        }
        Object.assign(repo, { root, branch: name || head, asked, gh, pr: root ? prButton({ branch: name, base, remote, pushed, gh }) : null });
      } catch { /* the machine is away: the next round tries again */ } finally { repo.loading = false; }
      if (this.repo === repo) cx.notify();
    });
  }

  // A button that does something with the shown agent's folder.
  action(t, id, label, icon, tip, onClick, off) {
    return h_flex().id(`status-${id}`).h_full().px(8).gap(5).flex_none().items_center().text_color(t.dim).cursor_pointer()
      .when(Boolean(off), (el) => el.opacity(0.55)).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(onClick)
      .child(svg(icon).size(12).flex_none().text_color(t.dim)).child(div().child(label));
  }

  // Keeps the center in step with the session: its tab strip shows once a file is open, another
  // session starts on its terminal, and the keyboard follows what is on show.
  syncCenter(root, tab) {
    const strip = find(root, "center-tabs"), shows = find(root, "main-stack")?.active;
    if (!strip || checking()) return;
    const open = docs().list.length > 0, want = (open || Boolean(focused()?.shown)) && shows !== "factory";
    if (want === Boolean(strip.hidden)) run(want ? "layout.show" : "layout.hide", { id: "center-tabs" });
    if (shows === "viewer" && (!open || (this.tab && tab !== this.tab))) showTerminal();
    if (shows === "viewer" && this.shows !== "viewer") run("factory-changes.focus");
    if (shows === "work" && ["viewer", "factory"].includes(this.shows)) {
      const pane = panes().find((p) => p.tab === tab && p.focused) ?? panes().find((p) => p.tab === tab);
      if (pane) run("pane.focus", { pane: pane.pane });
    }
    this.shows = shows;
  }

  // Writes the accent picked in Settings > Look into the theme, once per change.
  syncAccent(cx) {
    const pick = layoutOptions().accent;
    if (!pick || checking()) return;
    if (pick === "custom" && this.accentPick && this.accentPick !== pick) run("mod.open", { name: "factory-accent" });
    this.accentPick = pick;
    const hex = ACCENTS[pick] ?? shared("factory.accent"), applied = shared("factory.accent.applied") ?? ACCENTS.orange;
    if (!hex || hex === applied || this.painting) return;
    this.painting = true;
    cx.spawn(async (cx) => {
      const file = `${home()}/.config/herdr-app/themes/herdr-factory.json`;
      try {
        const text = await readTextFile(file);
        await writeTextFile(file, withAccent(text, hex), text);
      } catch (e) { notify({ title: "Could not change the accent color", body: String(e?.message ?? e), level: "warning" }); }
      setShared("factory.accent.applied", hex);
      this.painting = false;
      cx.notify();
    });
  }

  render(cx) {
    this.syncAccent(cx);
    track();
    const t = theme();
    const space = spaces().find((s) => s.active);
    const root = layout();
    // Factory is a page over the session.
    const page = find(root, "main-stack")?.active === "factory" ? "factory" : null;
    const tab = space?.tabs.find((item) => item.active)?.id;
    // This bar stays visible while the sidebar is hidden, so it also sees native tab changes.
    if (page && this.page === page && tab && tab !== this.tab) {
      run("layout.select", { stack: "main-stack", child: "work" });
    } else if (page && this.page !== page && !checking()) {
      run("factory-board.focus");
    }
    this.syncCenter(root, tab);
    this.page = page;
    this.tab = tab;
    const panel = find(root, "panel");
    const body = find(root, "panel-body");
    const open = Boolean(panel && !panel.hidden);
    const at = here();
    if (!checking() && this.repo?.key !== JSON.stringify([at.on, at.cwd])) this.loadRepo(cx);
    const repo = this.repo ?? {}, pr = repo.pr, folder = this.folder();
    const now = { folder, repo: Boolean(this.isRepo) };
    if (!checking() && JSON.stringify(now) !== JSON.stringify(shared("factory.here"))) setShared("factory.here", now);
    const group = () => h_flex().flex_none().h(20).rounded(6).border_1().border_color(t.border).overflow_hidden();
    return h_flex()
      .size_full()
      .px(16)
      .gap(14)
      .items_center()
      .bg(t.canvas)
      .font_family("Geist Mono")
      .text_size(10.5)
      .text_color(t.dim)
      .child(h_flex().flex_1().min_w(0).gap(12).items_center()
        .when(Boolean(repo.branch), (el) => el.child(h_flex().id("status-branch").min_w(0).gap(6).items_center().tooltip(`${repo.branch} in ${repo.root}`)
          .child(svg(I("branch")).size(12).flex_none().text_color(t.dim))
          .child(div().min_w(0).truncate().child(repo.branch)))))
      .when(Boolean(folder), (el) => el.child(group()
        .child(this.action(t, "terminal", "Terminal", I("terminal"), `New terminal in ${folder}`, () => this.openTerminal()))
        .when(Boolean(pr), (el) => el.child(this.action(t, "pr", pr.label, "mods/factory-status/pull-request.svg", pr.tip,
          (_e, cx) => (pr.url ? cx.open_url(pr.url) : notify({ title: "No pull request to open", body: pr.tip })), !pr.url)))))
      .child(group()
        .child(this.panel(t, "files", "Files", "mods/files/file.svg", open, body?.active === "files"))
        .when(Boolean(this.isRepo), (el) => el.child(this.panel(t, "changes", "Changes", "mods/workspace-chrome/git-compare.svg", open, body?.active === "changes"))));
  }
}
