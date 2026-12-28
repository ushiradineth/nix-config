// Draws a parsed diff: unified or side by side, wrapped or scrolling sideways, virtualized when it can be.
// A click on a line hands its row to `onPick`; comments sit under their line.
import { div, uniform_list } from 'gpui-kit'
import { h_flex, v_flex, Scrollbar } from 'gpui-base'
import { CODE, CLEAR, icon } from './ui.js'
import { pairRows } from './lib/diff.js'
import { anchor, changedSpan, pathOf, placeComments } from './lib/review.js'

const SIZE = 12
const ROW = 20
const CHAR = SIZE * 0.62
const WRAP_ROWS = 4000
const show = (s) => s.replace(/\t/g, '    ')

/** files (parseDiff) → rows for one view, with `comments` under their lines. */
export function diffRows(files, split, comments = []) {
  const rows = []
  for (const f of files) {
    const path = pathOf(f)
    if (files.length > 1) rows.push({ k: 'file', text: !f.from || f.from === '/dev/null' || f.to === f.from || f.to === '/dev/null' ? path : `${f.from} → ${f.to}`, add: f.add, del: f.del })
    for (const n of f.note) rows.push({ k: 'note', text: n })
    if (f.binary) rows.push({ k: 'note', text: 'Binary file changed' })
    const { at, outdated } = placeComments(f, comments.filter((c) => c.path === path))
    for (const c of outdated) rows.push({ k: 'comment', c, outdated: true })
    const notes = (...lines) => {
      const seen = new Set()
      for (const l of lines) for (const c of l ? [...(l.o !== undefined ? at.get(`old:${l.o}`) ?? [] : []), ...(l.n !== undefined ? at.get(`new:${l.n}`) ?? [] : [])] : []) {
        if (!seen.has(c)) rows.push({ k: 'comment', c })
        seen.add(c)
      }
    }
    for (const h of f.hunks) {
      rows.push({ k: 'hunk', text: h.header })
      const pairs = pairRows(h)
      const spans = new Map()
      for (const [l, r] of pairs) {
        const s = l && r && l !== r ? changedSpan(l.s, r.s) : null
        if (s) { spans.set(l, s.a); spans.set(r, s.b) }
      }
      if (split) for (const [l, r] of pairs) { rows.push({ k: 'pair', l, r, path, spans }); notes(l, r) }
      else for (const l of h.lines) { rows.push({ k: 'line', l, path, span: spans.get(l) }); notes(l) }
    }
  }
  return rows
}

/** The comment a click on this row starts. */
export function pickOf(r) {
  const l = r.k === 'line' ? r.l : r.k === 'pair' ? r.r ?? r.l : null
  return l ? { path: r.path, ...anchor(l) } : null
}

const longest = (rows) => rows.reduce((n, r) => Math.max(n, (r.k === 'line' ? r.l.s : r.k === 'comment' ? '' : r.text ?? '').length), 0)
const number = (t, n, w) => div().w(w).flex_none().pr(8).text_right().text_color(t.dim).child(n === undefined || n === null ? '' : String(n))

function code(t, l, span, wrap) {
  const tone = l.t === 'add' ? t.add : l.t === 'del' ? t.del : t.fg2
  if (wrap) return div().flex_1().min_w(0).pr(12).whitespace_normal().text_color(tone).child(show(l.s) || ' ')
  if (!span || span[0] === span[1]) return div().flex_1().min_w(0).pr(12).whitespace_nowrap().text_color(tone).child(show(l.s) || ' ')
  const [a, b] = span
  return h_flex().flex_1().min_w(0).pr(12).whitespace_nowrap().text_color(tone)
    .child(div().flex_none().child(show(l.s.slice(0, a))))
    .child(div().flex_none().rounded(2).bg(tone + '40').child(show(l.s.slice(a, b))))
    .child(div().flex_none().child(show(l.s.slice(b))))
}

function row(t, r, wrap, picked) {
  const base = (el) => (wrap ? el.min_h(ROW) : el.h(ROW)).w_full().flex_none()
  if (r.k === 'file') return base(h_flex().px(12).gap(10).items_center().bg(t.subtle).text_color(t.foreground))
    .child(div().flex_1().min_w(0).truncate().child(r.text))
    .child(div().text_color(t.add).child(`+${r.add}`)).child(div().text_color(t.del).child(`−${r.del}`))
  if (r.k === 'hunk') return base(div().px(12).flex().items_center().bg(t.subtle).text_color(t.dim).truncate()).child(r.text)
  if (r.k === 'note') return base(div().px(12).flex().items_center().text_color(t.muted).truncate()).child(r.text)
  if (r.k === 'comment') return base(h_flex().pl(12).pr(12).gap(7).items_center().bg(t.accent + '1f').text_color(t.foreground).cursor_pointer())
    .child(icon('message-square', 12).text_color(t.accent))
    .child(div().flex_1().min_w(0).truncate().child((r.outdated ? `Line ${r.c.line} changed · ` : '') + r.c.text.replace(/\s+/g, ' ')))
  const tint = (l) => (!l ? t.subtle : l.t === 'add' ? t.add + '1a' : l.t === 'del' ? t.del + '1a' : CLEAR)
  if (r.k === 'line') return base(h_flex().items_start().cursor_pointer()).bg(picked ? t.accent + '30' : tint(r.l)).hover((s) => s.bg(t.accent + '1f'))
    .child(number(t, r.l.t === 'del' ? r.l.o : r.l.n, 42))
    .child(div().w(14).flex_none().text_color(r.l.t === 'add' ? t.add : r.l.t === 'del' ? t.del : t.dim).child(r.l.t === 'add' ? '+' : r.l.t === 'del' ? '−' : ''))
    .child(code(t, r.l, r.span, wrap))
  const side = (l, left) => h_flex().flex_1().min_w(0).items_start().overflow_hidden().bg(tint(l))
    .when(left, (el) => el.border_r(1).border_color(t.border))
    .child(number(t, l ? (left ? l.o : l.n) : '', 38))
    .child(l ? code(t, l, r.spans.get(l), wrap) : div())
  return base(h_flex().items_start().cursor_pointer()).when(picked, (el) => el.bg(t.accent + '30')).child(side(r.l, true)).child(side(r.r, false))
}

/** The diff's area; fills its container, which needs a definite height. */
export function diffView(t, id, rows, { split, wrap, isPicked, onPick }) {
  const text = (el) => el.font_family(CODE).text_size(SIZE).line_height(`${ROW}px`)
  if (wrap) {
    return text(v_flex().id(`${id}-plain`).size_full().overflow_y_scrollbar().pb(20))
      .children(rows.slice(0, WRAP_ROWS).map((r, i) => div().id(`${id}-${i}`).w_full().flex_none().on_click((_e, cx) => onPick(r, cx)).child(row(t, r, true, isPicked(r)))))
      .when(rows.length > WRAP_ROWS, (el) => el.child(div().p(12).text_color(t.dim).child(`… ${rows.length - WRAP_ROWS} more lines`)))
  }
  // A virtual list's rows can't register handlers (they're rebuilt every frame): the list takes the clicks.
  const list = uniform_list(`${id}-rows`, rows.length, (i) => String(i), (range) => rows.slice(range.start, range.end).map((r) => row(t, r, false, isPicked(r)))).size_full()
    .on_item_click((key, cx) => { if (rows[Number(key)]) onPick(rows[Number(key)], cx) })
  return text(div().size_full().relative())
    .child(split ? list : div().id(`${id}-x`).size_full().overflow_x_scrollbar().child(div().min_w(Math.max(300, longest(rows) * CHAR + 90)).w_full().h_full().child(list)))
    .child(Scrollbar.vertical(`${id}-rows`).absolute().inset_0())
}
