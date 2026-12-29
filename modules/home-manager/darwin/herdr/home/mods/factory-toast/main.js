// Notifications that are for the person. Herdr posts one whenever any agent finishes a turn; here it shows
// only if the person wrote to that agent in that turn (`factory heard`). Questions, errors and agents that
// wait for the person always show. It names the agent the way the person knows it (`factory who`).
// Herdr's own sounds are off in settings.json, so this plays them.
// The look is Herdr's `toast`.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, closeOverlay, exec, home, playSound, props, run, terminals, theme } from "herdr";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

export default class FactoryToast extends View {
  init(_props, cx) {
    const p = props() ?? {}, terminal = p.action?.args?.terminal, finished = /\bfinished$/.test(p.title ?? "");
    this.title = p.title ?? "";
    this.body = p.body ?? "";
    this.shown = !terminal;
    if (checking()) return;
    const show = () => { this.shown = true; if (finished || p.level === "warning" || p.level === "error") playSound(finished ? "done" : "blocked"); };
    if (this.shown) return show();
    cx.spawn(async (cx) => {
      const ask = (command) => exec(`${home()}/.local/bin/factory`, [command, terminal], { timeout: 10000 }).then((r) => r.stdout.trim(), () => "");
      const [heard, who] = await Promise.all([finished ? ask("heard") : "", ask("who").then((text) => JSON.parse(text)).catch(() => null)]);
      if (heard === "agent") return closeOverlay(p.overlay);
      const what = /(needs you|finished)$/.exec(this.title)?.[0];
      if (who && what) {
        this.title = `${who.name} ${what}`;
        this.body = terminals().find((x) => x.address === terminal)?.report?.msg || who.on;
      }
      show();
      cx.notify();
    });
  }

  render(cx) {
    const t = theme();
    const p = props() ?? {};
    if (!this.shown) return div();
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = (value) => p.fitHeight
      ? div().child(value)
      : div().truncate().child(typeof value === "string" ? value.split("\n", 1)[0] : value);
    return h_flex()
      .id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(70).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      .px(18)
      .gap(12)
      .items_center()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(text(login ? `${login[1]} needs a login: run` : this.title).font_semibold().text_size(13).text_color(t.foreground))
          .when(!login && Boolean(this.body), (el) => el.child(text(this.body).text_size(12).text_color(t.muted)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
