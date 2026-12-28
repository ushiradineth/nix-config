// Asks for the custom accent color. Opens when Settings > Look > Accent color is set to Custom;
// the bottom bar (factory-status) writes the color into the theme.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { closeOverlay, props, setShared, shared, theme } from "herdr";
import { ACCENTS, parseHex } from "./accent.js";

export default class FactoryAccent extends View {
  init(_props, cx) {
    this.input = InputState.new({ placeholder: "#4c8dff" });
    this.input.set_value(shared("factory.accent") ?? theme().accent ?? ACCENTS.orange);
    this.input.on("change", (_e, cx) => cx.notify());
    this.input.on("submit", () => this.save());
    this.input.focus();
    cx.timer.after(300, () => this.input.focus());
  }

  save() {
    const hex = parseHex(this.input.value());
    if (!hex) return;
    setShared("factory.accent", hex);
    closeOverlay(props()?.overlay);
  }

  render() {
    const t = theme(), hex = parseHex(this.input.value());
    return v_flex().size_full().p(16).gap(12).bg(t.popover).text_color(t.foreground)
      .child(div().text_size(14).font_semibold().child("Accent color"))
      .child(h_flex().gap(10).items_center()
        .child(div().size(34).flex_none().rounded(8).border_1().border_color(t.input).bg(hex ?? t.background))
        .child(Input.new(this.input).flex_1().h(34).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).font_family("Geist Mono").text_size(13)))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().text_size(12).text_color(t.dim).child(hex ? "" : "Enter a hex color, such as #4c8dff"))
        .child(h_flex().id("accent-save").h(28).px(12).flex_none().items_center().rounded(7).bg(t.solid).text_color(t.solid_foreground).text_size(12)
          .when(!hex, (el) => el.opacity(0.5)).when(Boolean(hex), (el) => el.cursor_pointer().on_click(() => this.save())).child("Use color")));
  }
}
