// The center of the window: the tab strip over the work area, and the document it shows. Files, diffs and
// guide steps open here from the side panels.
import { div, svg } from 'gpui-kit'
import { h_flex, v_flex, Editor, EditorState, TextView } from 'gpui-base'
import { focused, layout, nextCommand, panes, readTextFile, settings, spaces } from 'herdr'
import { Git, payloads } from './git.js'
import { palette, MONO, CLEAR, icon, iconButton, button, mono, emptyBox, load, save } from './ui.js'
import { activeDoc, centerShows, closeDoc, docs, find, here, leave, openDoc, pinDoc, showDoc, showTerminal } from './where.js'
import { pickHunks } from './lib/review.js'
import { basename, joinPath, parentDir } from './lib/format.js'

const LANG = { ts: 'js', tsx: 'js', mts: 'js', cts: 'js', jsx: 'js', mjs: 'js', cjs: 'js', toml: 'yaml', yml: 'yaml', jsonc: 'json', svelte: 'html', vue: 'html', sh: 'bash', zsh: 'bash', py: 'python', rs: 'rust', md: 'markdown', mdx: 'markdown' }
const LIMIT = 400_000
const extOf = (path) => (basename(path).includes('.') ? path.split('.').pop().toLowerCase() : 'txt')
const isMarkdown = (path) => ['md', 'markdown', 'mdx'].includes(extOf(path))

/** The strip: the session's terminal, then what is open beside it. */
export class Tabs {
  constructor(cx) { this.cx = cx }

  session() {
    const tab = spaces().find((s) => s.active)?.tabs.find((x) => x.active)
    const pane = panes().find((p) => p.tab === tab?.id && p.terminal)
    const title = (pane?.title ?? '').replace(/^[^\p{L}\p{N}~/]+/u, '').trim()
    return tab?.named ? tab.name : title || pane?.program?.name || tab?.name || 'Terminal'
  }

  tab(t, { id, glyph, title, tip, on, preview, dirty, onClick, onDouble, onClose }) {
    return h_flex().id(id).h(28).min_w(60).max_w(230).pl(10).pr(onClose ? 4 : 10).gap(7).items_center().rounded(7).cursor_pointer().text_size(12.5)
      .bg(on ? t.selected : CLEAR).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_click((e) => (e.click_count === 2 ? onDouble?.() : onClick()))
      .on_mouse_down('middle', () => onClose?.())
      .child(glyph.size(13).flex_none().text_color(dirty ? t.accent : t.dim))
      .child(div().min_w(0).truncate().when(Boolean(preview), (el) => el.italic()).child(title))
      .when(Boolean(onClose), (el) => el.child(iconButton(t, `${id}-x`, 'x', 'Close', () => onClose(), { size: 20, glyph: 11 })))
  }

  render() {
    const t = palette()
    const { active, list } = docs()
    const viewing = centerShows() === 'viewer'
    const sub = focused()?.shown ? here() : null
    return h_flex().id('center-tabs').size_full().pt(8).px(2).gap(4).items_center().bg(t.canvas).overflow_x_scroll()
      .child(this.tab(t, { id: 'ct-terminal', glyph: icon('terminal'), title: this.session(), tip: sub ? 'Back to the manager' : 'Back to the terminal (Esc)', on: !viewing && !sub, onClick: () => { if (sub) leave(); showTerminal() } }))
      .when(Boolean(sub), (el) => el.child(this.tab(t, { id: 'ct-agent', glyph: icon('user'), title: sub.name, tip: `${sub.name}, in place of its manager`, on: !viewing, onClick: showTerminal, onClose: leave })))
      .children(list.map((d) => this.tab(t, {
        id: `ct-${d.id}`, title: d.title, on: viewing && d.id === active, preview: !d.pinned,
        glyph: d.kind === 'file' ? svg('mods/factory-files/file.svg') : icon(d.kind === 'guide' ? 'route' : 'split'),
        tip: [d.path ?? d.title, d.at?.parent ? `in ${d.at.name}` : null, d.pinned ? null : 'Double-click to keep it open'].filter(Boolean).join('\n'),
        onClick: () => showDoc(d.id), onDouble: () => pinDoc(d.id), onClose: () => closeDoc(d.id),
      })))
  }
}

/** One document. Diffs, comments and reviews work as in the Changes panel, which it extends. */
export class Center extends Git {
  constructor(cx) {
    super(cx)
    this.splitKey = 'center.split'
    this.split = load('center.split', true)
    this.source = false
    this.handle = cx.focus_handle()
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand().catch(() => null)
        if (command === null) return
        if (command === 'focus') this.handle.focus()
      }
    })
  }

  close() {
    super.close()
    this.code?.release()
  }

  visible() { return find(layout(), 'main-stack')?.active === 'viewer' }

  sync(cx) {
    const doc = activeDoc()
    const key = doc ? `${doc.id}#${doc.step ?? ''}#${doc.from ?? ''}` : null
    if (key === this.key) return
    this.key = key
    this.reset()
    this.code?.release()
    this.code = null
    this.text = null
    this.fileNote = null
    this.doc = doc
    if (!doc) return
    this.at = doc.at ?? {}
    this.on = doc.on ?? null
    this.scope = doc.scope ?? 'local'
    const payload = payloads.get(doc.id)
    this.info = { repo: true, root: doc.root, files: [], extra: { from: doc.from, parsed: doc.mode === 'pr' ? payload ?? [] : null } }
    this.gone = !payload && (doc.kind === 'guide' || doc.mode === 'pr')
    this.guide = doc.kind === 'guide' ? payload : null
    if (this.gone) return
    // Outside the render, which makes no view state.
    cx.timer.after(0, (cx) => {
      if (this.key !== key) return
      if (doc.kind === 'file') this.readFile(cx)
      else if (this.guide) {
        const s = this.guide.steps[doc.step]
        this.open(cx, { mode: 'guide', step: doc.step, path: s.title, text: s.text, files: pickHunks(this.guide.hunks, s.hunks) })
      } else this.open(cx, { path: doc.path, orig: doc.orig, mode: doc.mode, sha: doc.sha })
    })
  }

  /** The timer's refresh: the file or diff follows the disk. */
  reload(cx) {
    this.loadedAt = Date.now()
    if (!this.doc || this.gone) return
    if (this.doc.kind === 'file') this.readFile(cx)
    else if (this.sel && ['staged', 'unstaged', 'untracked', 'branch'].includes(this.sel.mode)) this.loadDiff(cx, this.sel, true)
  }

  readFile(cx) {
    const { key, doc } = this
    cx.spawn(async (cx) => {
      let text = null
      let note = null
      try {
        text = await readTextFile(joinPath(doc.root, doc.path), { on: doc.on })
        if (text === null) note = 'This file is no longer there.'
        else if (text.includes('\0')) note = 'Binary file: no text to show.'
      } catch {
        note = 'This file can’t be shown: it is binary, over 1 MB or unreadable.'
      }
      if (this.key !== key) return
      this.fileNote = note
      if (note || text === this.text) return cx.notify()
      this.text = text
      const t = palette()
      this.code?.release()
      this.code = EditorState.new({
        language: LANG[extOf(doc.path)] ?? extOf(doc.path), readonly: true, value: text.length > LIMIT ? `${text.slice(0, LIMIT)}\n… (cut here)` : text,
        syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
      })
      cx.notify()
    })
  }

  fileBody(t) {
    if (this.fileNote) return emptyBox(t, this.fileNote)
    if (!this.code) return div()
    if (isMarkdown(this.doc.path) && !this.source) {
      return div().id('center-md').size_full().overflow_y_scrollbar().px(28).py(20)
        .child(div().max_w(860).text_size(13.5).child(TextView.markdown(`md-${this.doc.id}`, this.text).raw_html(false).selectable(true)))
    }
    const font = settings()
    return Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).size_full()
  }

  header(t, cx) {
    const { doc, guide } = this
    const n = this.notes.length
    const to = n ? this.recipient() : null
    const bar = h_flex().h(40).flex_none().pl(14).pr(8).gap(8).items_center().border_b(1).border_color(t.border)
    if (guide) {
      const go = (by) => () => openDoc({ ...doc, step: doc.step + by }, true)
      bar.child(iconButton(t, 'c-prev', 'back', 'Previous step', doc.step > 0 ? go(-1) : () => {}))
        .child(mono(t, `${doc.step + 1} of ${guide.steps.length}`, 11, t.muted))
        .child(button(t, 'c-next', 'Next', go(1), { enabled: doc.step < guide.steps.length - 1 }))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(guide.steps[doc.step].title))
    } else {
      bar.child(div().flex_none().max_w(320).truncate().text_size(13).font_semibold().child(basename(doc.path ?? doc.title)))
        .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(11).text_color(t.dim)
          .child([doc.sha?.slice(0, 7), doc.path?.includes('/') ? parentDir(doc.path) : null].filter(Boolean).join(' · ')))
    }
    if (doc.at?.parent) bar.child(div().flex_none().max_w(180).truncate().text_size(11.5).text_color(t.accent).child(doc.at.name))
    if (n > 0 && doc.kind !== 'file') bar.child(button(t, 'c-send', this.sending ? 'Sending…' : `Send review · ${n}`, (cx) => this.sendReview(cx), { primary: true, glyph: 'send', enabled: Boolean(to) && !this.sending }))
    if (doc.kind === 'file' && isMarkdown(doc.path)) bar.child(this.ghost(t, 'c-source', 'split', 'Source', this.source, (cx) => { this.source = !this.source; cx.notify() }))
    if (doc.kind !== 'file') {
      bar.child(this.ghost(t, 'c-split', 'split', 'Split', this.split, (cx) => this.setSplit(!this.split, cx)))
        .child(this.ghost(t, 'c-wrap', 'wrap', 'Wrap', this.wrap, (cx) => { this.wrap = !this.wrap; save('git.wrap', this.wrap); cx.notify() }))
    }
    if (doc.kind === 'diff' && ['staged', 'unstaged', 'untracked', 'branch'].includes(doc.mode)) {
      bar.child(iconButton(t, 'c-file', 'open', 'Open the file', () => openDoc({ id: `file:${doc.on ?? ''}:${doc.root}:${doc.path}`, kind: 'file', title: basename(doc.path), path: doc.path, root: doc.root, on: doc.on, at: doc.at })))
    }
    return bar.child(iconButton(t, 'c-close', 'x', 'Close (⌘W)', () => closeDoc(doc.id)))
  }

  render(cx) {
    this.sync(cx)
    const t = palette()
    const root = v_flex().id('factory-center').size_full().min_h(0).overflow_hidden().rounded(10).border_1().border_color(t.border).bg(t.background).text_color(t.foreground).text_size(12.5)
      .track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === 'escape' && !this.draft) { cx.stop_propagation(); showTerminal() } })
    const doc = this.doc
    if (!doc) return root
    return root.child(this.header(t, cx))
      .child(this.gone ? emptyBox(t, 'No longer here', 'Open it again from the Changes panel.')
        : doc.kind === 'file' ? div().flex_1().min_h(0).child(this.fileBody(t))
          : this.sel ? this.diffBody(t) : div())
  }
}
