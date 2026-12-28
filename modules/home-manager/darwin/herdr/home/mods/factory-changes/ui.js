// The theme's colors plus the few this mod adds, and the small elements every part draws.
import { div, svg } from 'gpui-kit'
import { h_flex } from 'gpui-base'
import { theme, checking } from 'herdr'

export const MONO = 'Geist Mono'
export const CODE = 'JetBrains Mono'
export const MOD = 'factory-changes'
export const CLEAR = '#00000000'

export function palette() {
  const t = theme()
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(t.background.slice(i, i + 2), 16) / 255)
  return { ...t, light: 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5, fg2: t.foreground, line2: t.input ?? t.border, subtle: t.raised, add: t.ansi2, del: t.ansi1, warn: t.ansi3 }
}

export const icon = (name, size = 15) => svg(`mods/${MOD}/icons/${name}.svg`).size(size).flex_none()

export function iconButton(t, id, name, tip, onClick, { on = false, size = 26, glyph = 14 } = {}) {
  return h_flex().id(id).size(size).flex_none().items_center().justify_center().rounded(6)
    .text_color(on ? t.accent : t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(on ? t.accent : t.foreground))
    .tooltip(tip).accessibility_label(tip)
    .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
    .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx) })
    .child(icon(name, glyph))
}

/** A text button; `primary` for the one that acts, `enabled: false` greys it out. */
export function button(t, id, text, onClick, { primary = false, enabled = true, glyph } = {}) {
  return h_flex().id(id).h(28).px(10).gap(6).flex_none().items_center().rounded(7).border_1().text_size(12)
    .border_color(primary && enabled ? t.solid : t.line2).bg(primary && enabled ? t.solid : t.raised)
    .text_color(!enabled ? t.dim : primary ? t.solid_foreground : t.foreground)
    .when(enabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => onClick(cx)))
    .when(Boolean(glyph), (el) => el.child(icon(glyph, 12))).child(text)
}

export const label = (t, text, color) => div().flex_none().font_family(MONO).text_size(10.5).font_medium().text_color(color ?? t.muted).child(String(text).toUpperCase())
export const mono = (t, text, size = 11, color) => div().font_family(MONO).text_size(size).text_color(color ?? t.dim).child(String(text))

export function emptyBox(t, big, sub) {
  return div().size_full().flex().items_center().justify_center().p(24)
    .child(div().max_w(320).flex().flex_col().gap(6).items_center()
      .child(div().text_size(13.5).font_medium().text_color(t.foreground).child(big))
      .when(Boolean(sub), (el) => el.child(mono(t, sub, 11.5, t.muted).text_center().whitespace_normal())))
}

/** A remembered choice (localStorage, shared by every copy of the mod). */
export function load(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}
export const save = (key, value) => { if (!checking()) localStorage.setItem(key, JSON.stringify(value)) }
