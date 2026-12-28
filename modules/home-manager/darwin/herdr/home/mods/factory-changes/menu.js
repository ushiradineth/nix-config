// Popups: a context menu described by props (items with serializable actions).
import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { props, closeOverlay, run, setShared, notify, focused, panes } from 'herdr'
import { palette, MONO, CLEAR, icon } from './ui.js'

/**
 * An item's `do`:
 *   { copy: text }                     to the clipboard
 *   { insert: text }                   at the focused terminal's prompt
 *   { shared: key, value }             hand-off to the view
 * An item with `check` (true or false) is a toggle: a check mark shows when it's on.
 */
function perform(action, cx) {
  if ('copy' in action) {
    cx.write_to_clipboard(action.copy)
    notify({ title: 'Copied', body: action.copy, level: 'success', timeout: 1800 })
  } else if ('insert' in action) {
    cx.write_to_clipboard(action.insert)
    const pane = focused()?.pane ?? panes().find((p) => p.focused)?.pane
    if (pane) run('pane.focus', { pane })
    run('terminal.paste')
  } else if ('shared' in action) setShared(action.shared, action.value)
}

export class Menu {
  constructor(cx, p) {
    this.p = p
    this.at = -1
    this.focus = cx.focus_handle()
    this.focus.focus()
  }

  close() {
    closeOverlay(props().overlay)
  }

  pick(item, cx) {
    if (item.do) perform(item.do, cx)
    this.close()
  }

  items(t) {
    const list = this.p.items ?? []
    const actionable = list.filter((i) => i.label && !i.header)
    return list.map((item, n) => {
      if (item.sep) return div().h(1).mx(2).my(4).bg(t.line2)
      if (item.header) return div().px(8).pt(7).pb(5).font_family(MONO).text_size(10.5).font_medium().text_color(t.dim).truncate().child(item.header.toUpperCase())
      const k = actionable.indexOf(item) === this.at
      const danger = Boolean(item.danger)
      const activeBg = danger ? t.del : t.accent
      const activeFg = danger ? t.canvas : t.accent_foreground
      return h_flex().id(`mi-${n}`).h(28).px(8).gap(10).items_center().rounded(5).cursor_pointer()
        .bg(k ? activeBg : CLEAR).text_color(k ? activeFg : danger ? t.del : t.fg2)
        .hover((s) => s.bg(activeBg).text_color(activeFg))
        .on_click((_e, cx) => this.pick(item, cx))
        .when('check' in item, (el) => el.child(div().w(14).flex_none().when(Boolean(item.check), (el) => el.child(icon('check', 14)))))
        .when(Boolean(item.icon), (el) => el.child(icon(item.icon, 14).opacity(0.85)))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(item.label))
        .when(Boolean(item.shortcut), (el) => el.child(div().font_family(MONO).text_size(10.5).opacity(0.6).child(item.shortcut)))
    })
  }

  render() {
    const t = palette()
    const actionable = (this.p.items ?? []).filter((i) => i.label && !i.header)
    return v_flex().id('changes-menu').size_full().p(5).bg(t.popover).text_color(t.fg2).overflow_y_scrollbar()
      .track_focus(this.focus)
      .on_key_down((e, cx) => {
        if (e.key === 'escape') return this.close()
        if (!actionable.length) return
        if (e.key === 'down') this.at = (this.at + 1) % actionable.length
        else if (e.key === 'up') this.at = (this.at - 1 + actionable.length) % actionable.length
        else if (e.key === 'enter' && this.at >= 0) return this.pick(actionable[this.at], cx)
        else return
        cx.notify()
      })
      .children(this.items(t))
  }
}
