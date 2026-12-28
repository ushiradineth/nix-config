// The Changes view: the repository the shown agent works in.
import { div, uniform_list, PathBuilder } from 'gpui-kit'
import { h_flex, v_flex, Input, InputState, Textarea, TextareaState, Scrollbar } from 'gpui-base'
import { exec, hc, run, readTextFile, watchFolder, openOverlay, shared, setShared, settings, home, notify, layout, terminals, window as win, checking } from 'herdr'
import { palette, MONO, MOD, CLEAR, icon, iconButton, button, label, mono, emptyBox, load, save } from './ui.js'
import { here, leave, hasCenter, openDoc, activeDoc } from './where.js'
import { diffRows, diffView, pickOf } from './diffview.js'
import { parseDiff } from './lib/diff.js'
import { logArgs, parseStatusZ, parseNumstatZ, parseLog, groupChanges, parseRefs, checkoutArgs } from './lib/gitparse.js'
import { guidePrompt, hunksOf, newFileDiff, parseGuide, parseNameStatusZ, pathOf, pickHunks, reviewMessage } from './lib/review.js'
import { layoutGraph, WIP } from './lib/graph.js'
import { ago, basename, inside, parentDir, joinPath, tildify } from './lib/format.js'

const DARK_LANES = ['#c8f25a', '#5ab0ff', '#f2a65a', '#c792ea', '#4fd1c5', '#ff7b72', '#e9d35b', '#7fd6e8']
const LIGHT_LANES = ['#4d7c0f', '#1d6fd8', '#c96a14', '#8238b8', '#0d8a7e', '#cf2d2a', '#a37b00', '#0e7490']
const H = 26
const W = 12
const X0 = 10
const LOG_LIMIT = 500
// Reads write nothing under .git: the folder watch would see it, and every refresh would start the next one.
const READ = ['--no-optional-locks', '-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', '-c', 'diff.autoRefreshIndex=false']
const SCOPES = [['local', 'Local', 'Uncommitted changes'], ['branch', 'Branch', 'Everything since the branch left main, uncommitted changes included'], ['pr', 'PR', 'The pull request on GitHub']]
const SCOPE_NAME = { local: 'uncommitted changes', branch: 'branch changes', pr: 'pull request' }
const TO = 'factory-changes.to' // repo → the terminal its reviews go to
const GUIDE_MODEL = 'sonnet'

/** What a document needs that is too big for shared state: guides and pull request diffs. Lost on restart. */
export const payloads = globalThis[Symbol.for('factory-changes.payloads')] ??= new Map()
const COMMENTS = 'factory-changes.comments' // repo → [{ path, side, line, code, text }]
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const docId = (sel, root, on) => ['diff', sel.mode, on ?? '', root, sel.sha ?? '', sel.path].join(':')

/** Whether this mod is on show in the layout (true where it can't tell, as in a tab). */
function shown() {
  const walk = (node, ok) => {
    if (!node || typeof node !== 'object') return null
    if (node.content?.mod === MOD && !node.content.props?.part) return ok && !node.hidden
    for (const child of node.children ?? []) {
      const found = walk(child, ok && !node.hidden && (node.type !== 'stack' || node.active === child.id))
      if (found !== null) return found
    }
    return null
  }
  return walk(layout(), true) ?? true
}

// History filters, picked from the filter menu (a popup, so they travel through shared).
const LOG_OPTS = 'factory-changes.log'
const logOpts = () => {
  const o = shared(LOG_OPTS) ?? {}
  return { firstParent: Boolean(o.firstParent), branch: Boolean(o.branch) }
}


// ---- graph cell

const x = (j) => X0 + j * W
function curve(b, x1, y1, x2, y2) {
  b.move_to(x1, y1)
  if (x1 === x2) b.line_to(x2, y2)
  else b.cubic_bezier_to(x2, y2, x1, (y1 + y2) / 2, x2, (y1 + y2) / 2)
  return b
}
function circle(b, cx, cy, r) {
  return b.move_to(cx + r, cy).arc_to(r, r, 0, false, true, cx - r, cy).arc_to(r, r, 0, false, true, cx + r, cy).close()
}
const layer = (path, color) => window.paint_path(path, color).absolute().top(0).left(0).size_full()

function graphCell(t, r, width, isHead) {
  const lanes = t.light ? LIGHT_LANES : DARK_LANES
  const lane = (i) => (i === WIP ? t.dim : lanes[i % lanes.length])
  const yc = H / 2
  const node = x(r.col)
  const layers = []
  r.before.forEach((h, j) => {
    if (!h) return
    const b = PathBuilder.stroke(1.6)
    if (r.beforeColors[j] === WIP) b.dash_array([3, 3])
    layers.push(layer((h === r.c.hash ? curve(b, x(j), 0, node, yc) : curve(b, x(j), 0, x(j), H)).build(), lane(r.beforeColors[j])))
  })
  r.parentCols.forEach((k, i) => layers.push(layer(curve(PathBuilder.stroke(1.6), node, yc, x(k), H).build(), lane(i === 0 ? r.color : r.afterColors[k]))))
  if (isHead) layers.push(layer(circle(PathBuilder.stroke(1.4), node, yc, 7).build(), t.accent))
  if (r.c.parents.length > 1) {
    layers.push(layer(circle(PathBuilder.fill(), node, yc, 3.6).build(), t.chrome))
    layers.push(layer(circle(PathBuilder.stroke(1.8), node, yc, 3.6).build(), lane(r.color)))
  } else layers.push(layer(circle(PathBuilder.fill(), node, yc, 4).build(), lane(r.color)))
  return div().w(width).h(H).flex_none().relative().children(layers)
}

function wipCell(t, width) {
  return div().w(width).h(H).flex_none().relative()
    .child(layer(PathBuilder.stroke(1.6).dash_array([3, 3]).move_to(x(0), H / 2).line_to(x(0), H).build(), t.dim))
    .child(layer(circle(PathBuilder.fill(), x(0), H / 2, 4).build(), t.chrome))
    .child(layer(circle(PathBuilder.stroke(1.4).dash_array([2, 2]), x(0), H / 2, 4).build(), t.muted))
}

function refBadges(t, refs) {
  const tone = { head: [t.accent_foreground, t.accent, t.accent], branch: [t.accent, t.accent + '24', t.accent + '5a'], remote: [t.ansi4, t.ansi4 + '14', t.ansi4 + '5a'], tag: [t.warn, t.warn + '14', t.warn + '5a'], stash: [t.muted, CLEAR, t.line2] }
  return parseRefs(refs).map((r) => {
    const [fg, bg, line] = tone[r.kind] ?? tone.branch
    return h_flex().h(18).px(6).mr(5).flex_none().items_center().rounded(4).border_1().border_color(line).bg(bg)
      .font_family(MONO).text_size(10.5).font_medium().text_color(fg)
      .child(`${r.kind === 'tag' ? '◆ ' : r.kind === 'head' ? '● ' : ''}${r.name}`)
  })
}

const ST_COLOR = (t, st) => ({ M: t.warn, A: t.add, D: t.del, R: t.done, C: t.done, U: t.del, '?': t.add }[st] ?? t.muted)

function statBar(t, add, del) {
  if (add === null || add === undefined || del === null) return mono(t, 'bin', 11)
  const total = add + del
  const a = total ? Math.round((add / total) * 5) : 0
  return h_flex().gap(6).flex_none().items_center().font_family(MONO).text_size(11)
    .when(add > 0, (el) => el.child(div().text_color(t.add).child(`+${add}`)))
    .when(del > 0, (el) => el.child(div().text_color(t.del).child(`−${del}`)))
    .child(h_flex().gap(1).children([0, 1, 2, 3, 4].map((i) => div().size(6).rounded(1).bg(!total ? t.line2 : i < a ? t.add : t.del))))
}

export class Git {
  constructor(cx) {
    this.view = load('git.view', 'changes')
    this.scope = 'local'
    this.split = load('git.split', false)
    this.wrap = load('git.wrap', false)
    this.bottomH = load('git.bottomH', 420)
    this.guides = new Map() // repo and scope → the guide written for it
    this.q = ''
    this.reset()
    this.filterInput = InputState.new({ placeholder: 'Filter commits' })
    this.filterInput.on('change', (_e, cx) => { this.q = this.filterInput.value(); cx.notify() })
    this.message = InputState.new({ placeholder: 'Commit message' })
    this.message.on('change', (_e, cx) => cx.notify())
    this.message.on('submit', (_e, cx) => this.commitAll(cx))
    this.note = TextareaState.new({ placeholder: 'Leave a comment for the agent', rows: 2 })
    this.note.set_auto_grow(2, 5)
    this.note.set_soft_wrap(true)
    this.note.on('submit', (_e, cx) => this.addComment(cx))
    if (checking()) return
    cx.timer.every(2000, (cx) => {
      if (win()?.visible === false || !this.visible()) { this.wasHidden = true; return }
      if (this.wasHidden || Date.now() - (this.loadedAt ?? 0) > 10_000) this.reload(cx)
      this.wasHidden = false
    })
  }

  close() {
    this.watch?.cancel()
    for (const s of [this.filterInput, this.message, this.note]) s.release?.()
  }

  visible() { return shown() }

  reset() {
    this.info = null
    this.commits = []
    this.sel = null // { path, mode: staged | unstaged | untracked | branch | pr | guide | commit, sha }
    this.commit = null // selected commit hash
    this.detail = null
    this.files = null
    this.rows = []
    this.draft = null // the comment being written
    this.error = null
  }

  sync(cx) {
    const h = here()
    this.at = h
    const key = JSON.stringify([h.on, h.cwd])
    if (key === this.key) return
    this.key = key
    // Workers commit as they go, so theirs open on the branch; each kind keeps its own last pick.
    this.scopeKey = h.parent ? 'git.scope.worker' : 'git.scope'
    this.scope = load(this.scopeKey, h.parent ? 'branch' : 'local')
    this.on = h.on
    this.cwd = h.cwd
    this.reset()
    this.watch?.cancel()
    this.watch = null
    this.watchKey = null
    this.pr = null
    this.message.set_value('')
    this.reload(cx)
  }

  get repoKey() { return `${this.on ?? ''}:${this.info?.root ?? ''}` }
  get notes() { return shared(COMMENTS)?.[this.repoKey] ?? [] }
  setNotes(list, repoKey = this.repoKey) {
    const all = { ...shared(COMMENTS), [repoKey]: list }
    if (!list.length) delete all[repoKey]
    setShared(COMMENTS, all)
    this.redraw()
  }

  git(args, cwd) {
    return exec('git', [...READ, ...args], { cwd: cwd ?? this.info?.root ?? this.cwd, on: this.on })
  }

  /** What the Branch and PR scopes list: { files, base, title } or { error }. */
  async scopeFiles(run, status, key) {
    if (this.scope === 'branch') {
      const origin = await run(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'])
      let base = origin.code === 0 ? origin.stdout.trim() : null
      for (const name of base ? [] : ['main', 'master']) {
        if (!base && (await run(['rev-parse', '-q', '--verify', `refs/heads/${name}`])).code === 0) base = name
      }
      if (!base) return { error: 'There is no main or master branch to compare with.' }
      const mb = await run(['merge-base', 'HEAD', base])
      if (mb.code !== 0) return { error: `This branch shares no history with ${base}.` }
      const from = mb.stdout.trim()
      const [num, names] = await Promise.all([run(['diff', '--numstat', '-z', '-M', from]), run(['diff', '--name-status', '-z', '-M', from])])
      const st = parseNameStatusZ(names.stdout)
      return { base, from, files: [...parseNumstatZ(num.stdout).map((f) => ({ ...f, st: st.get(f.path) ?? 'M', mode: 'branch' })), ...status.filter((f) => f.x === '?').map((f) => ({ path: f.path, st: '?', mode: 'untracked' }))] }
    }
    if (this.pr?.key === key && Date.now() - this.pr.at < 60_000) return this.pr
    const gh = (args) => exec('gh', args, { cwd: this.info?.root ?? this.cwd, on: this.on, timeout: 30_000 }).catch((e) => ({ code: 1, stdout: '', stderr: String(e?.message ?? e) }))
    const view = await gh(['pr', 'view', '--json', 'number,title,url,baseRefName'])
    const diff = view.code === 0 ? await gh(['pr', 'diff', '--color', 'never']) : view
    if (diff.code !== 0) return { key, at: Date.now(), error: diff.stderr.trim().split('\n')[0] || 'No pull request for this branch.' }
    const pr = JSON.parse(view.stdout)
    const parsed = parseDiff(diff.stdout)
    return { key, at: Date.now(), base: pr.baseRefName, title: `#${pr.number} ${pr.title}`, parsed, files: parsed.map((f) => ({ path: pathOf(f), add: f.binary ? null : f.add, del: f.binary ? null : f.del, mode: 'pr', st: f.from === '/dev/null' || f.note.some((n) => n.startsWith('new')) ? 'A' : f.to === '/dev/null' || f.note.some((n) => n.startsWith('deleted')) ? 'D' : f.from !== f.to ? 'R' : 'M' })) }
  }

  reload(cx) {
    // One load per folder at a time; a load for a folder left behind doesn't hold up the new one.
    if (!this.cwd || this.loading === this.key) return
    const key = this.key
    const scope = this.scope
    const opts = logOpts()
    this.loading = key
    this.loadedAt = Date.now()
    this.logKey = JSON.stringify(opts)
    cx.spawn(async (cx) => {
      try {
        // Rejects when the machine can't be reached: that is not "no repository" (see catch).
        const top = await this.git(['rev-parse', '--show-toplevel'], this.cwd)
        if (this.key !== key) return
        this.error = null
        if (top.code !== 0) {
          this.info = { repo: false }
          return
        }
        const root = top.stdout.trim()
        const run = (args) => exec('git', [...READ, ...args], { cwd: root, on: this.on })
        const [st, staged, unstaged, branch, up, ab, head, log] = await Promise.all([
          run(['status', '--porcelain=v1', '-z', '--untracked-files=all']),
          run(['diff', '--cached', '--numstat', '-z', '-M']),
          run(['diff', '--numstat', '-z']),
          run(['rev-parse', '--abbrev-ref', 'HEAD']),
          run(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']),
          run(['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']),
          run(['rev-parse', 'HEAD']),
          run(logArgs(opts, LOG_LIMIT)),
        ])
        if (this.key !== key) return
        const files = st.code === 0 ? parseStatusZ(st.stdout) : []
        const extra = scope === 'local' ? null : await this.scopeFiles(run, files, key)
        if (this.key !== key) return
        if (scope !== this.scope) { this.again = true; return }
        if (scope === 'pr') this.pr = extra
        const [ahead, behind] = ab.code === 0 ? ab.stdout.trim().split(/\s+/).map(Number) : [0, 0]
        this.info = {
          repo: true, root, files, scope, extra,
          groups: groupChanges(files, parseNumstatZ(staged.stdout), parseNumstatZ(unstaged.stdout)),
          branch: branch.stdout.trim() || 'HEAD',
          upstream: up.code === 0 ? up.stdout.trim() : null, ahead, behind,
        }
        this.head = head.code === 0 ? head.stdout.trim() : null
        this.commits = log.code === 0 ? parseLog(log.stdout) : []
        this.firstParent = opts.firstParent
        this.startWatch(cx, root)
        // A diff on show follows the file as it changes.
        if (this.sel && !['commit', 'guide', 'pr'].includes(this.sel.mode)) this.loadDiff(cx, this.sel, true)
      } catch (e) {
        if (this.key === key) this.error = String(e?.message ?? e)
      } finally {
        if (this.loading === key) this.loading = null
        if (this.again) { this.again = false; this.reload(cx) }
        cx.notify()
      }
    })
  }

  startWatch(cx, root) {
    const key = this.key
    if (this.on || (this.watchKey === key && this.watchRoot === root)) return
    this.watch?.cancel()
    this.watchKey = key
    this.watchRoot = root
    cx.spawn(async (cx) => {
      const mine = () => this.watchKey === key && this.watchRoot === root
      try {
        while (mine()) {
          const w = (this.watch = watchFolder(root))
          const paths = await w
          if (!paths.length || !mine()) continue
          await cx.sleep(800)
          if (this.visible()) this.reload(cx)
          else this.wasHidden = true
        }
      } catch {
        // Cancelled or unwatchable: the 10 s refresh takes over.
      }
      if (mine()) this.watch = null
    })
  }

  /** Opens a diff in the center, or below the list where the layout has no center. */
  pick(cx, sel, pin = false) {
    if (!hasCenter()) return this.open(cx, sel)
    const { root, extra } = this.info
    const id = docId(sel, root, this.on)
    if (sel.mode === 'pr') payloads.set(id, extra.parsed.filter((f) => pathOf(f) === sel.path))
    openDoc({ id, kind: 'diff', title: basename(sel.path), path: sel.path, orig: sel.orig, mode: sel.mode, sha: sel.sha, from: extra?.from, ...this.origin() }, pin)
  }

  /** What every document keeps of where it was opened from. */
  origin() {
    const { terminal, parent, name } = this.at
    return { root: this.info.root, on: this.on, scope: this.scope, at: { terminal, parent, name } }
  }

  isOpen(sel) {
    return hasCenter() ? activeDoc()?.id === docId(sel, this.info.root, this.on) : this.sel?.path === sel.path && this.sel?.mode === sel.mode
  }

  open(cx, sel) {
    this.sel = sel
    this.files = null
    this.rows = []
    this.draft = null
    this.diffNote = null
    this.loadDiff(cx, sel)
    cx.notify()
  }

  setScope(scope, cx) {
    if (scope === this.scope) return
    this.scope = scope
    save(this.scopeKey, scope)
    this.sel = null
    this.draft = null
    this.pr = null
    if (this.loading) this.again = true
    else this.reload(cx)
    cx.notify()
  }

  redraw() {
    this.drawn = JSON.stringify(this.notes)
    if (this.files) this.rows = diffRows(this.files, this.split, this.sel?.mode === 'commit' ? [] : this.notes)
  }

  loadDiff(cx, sel, quiet = false) {
    const key = this.key
    const { root, extra } = this.info
    const fixed = sel.mode === 'pr' ? extra?.parsed?.filter((f) => pathOf(f) === sel.path) : sel.mode === 'guide' ? sel.files : null
    if (fixed) {
      this.files = fixed
      return this.redraw()
    }
    cx.spawn(async (cx) => {
      let text = ''
      let note = null
      try {
        if (sel.mode === 'untracked') {
          const body = await readTextFile(joinPath(root, sel.path), { on: this.on })
          if (body?.includes('\0')) note = 'Binary file'
          else if (body) text = newFileDiff(sel.path, body)
        } else {
          const plain = ['--no-color', '--no-ext-diff', '--no-textconv']
          const args = sel.mode === 'staged' ? ['diff', '--cached', '-M', ...plain, '--', sel.path]
            : sel.mode === 'unstaged' ? ['diff', ...plain, '--', sel.path]
              : sel.mode === 'branch' ? ['diff', '-M', ...plain, extra.from, '--', ...(sel.orig ? [sel.orig] : []), sel.path]
                : ['show', '--format=', '-M', '--first-parent', ...plain, sel.sha, '--', sel.path]
          const r = await exec('git', [...READ, ...args], { cwd: root, on: this.on })
          text = r.stdout
          if (r.code !== 0) note = r.stderr.trim()
        }
      } catch (e) {
        note = String(e?.message ?? e)
      }
      if (this.key !== key || this.sel !== sel) return
      this.files = parseDiff(text)
      this.redraw()
      this.diffNote = note ?? (this.rows.length || quiet ? null : 'No text changes')
      cx.notify()
    })
  }

  pickCommit(cx, hash) {
    this.commit = hash
    this.sel = null
    this.detail = null
    const key = this.key
    cx.spawn(async (cx) => {
      const [meta, num, names] = await Promise.all([
        this.git(['show', '-s', '--decorate=full', '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%B', hash]),
        this.git(['diff-tree', '--no-commit-id', '-r', '--root', '-M', '-m', '--first-parent', '--numstat', '-z', hash]),
        this.git(['diff-tree', '--no-commit-id', '-r', '--root', '-M', '-m', '--first-parent', '--name-status', '-z', hash]),
      ]).catch(() => [null, null, null])
      if (this.key !== key || this.commit !== hash || meta?.code !== 0) return
      const [h, parents, author, email, at, refs, message] = meta.stdout.split('\x1f')
      const status = parseNameStatusZ(names.stdout)
      this.detail = {
        hash: h, parents: parents ? parents.split(' ') : [], author, email, time: Number(at) * 1000,
        refs: refs ? refs.split(', ').filter(Boolean) : [], message: (message ?? '').trim(),
        files: parseNumstatZ(num.stdout).map((f) => ({ ...f, st: status.get(f.path) ?? 'M' })),
      }
      cx.notify()
    })
    cx.notify()
  }

  setSplit(v, cx) {
    this.split = v
    save(this.splitKey ?? 'git.split', v)
    this.redraw()
    cx.notify()
  }

  menuFor(path) {
    const abs = joinPath(this.info.root, path)
    const items = [
      { header: basename(path) },
      { label: 'Copy path', icon: 'copy', do: { copy: abs } },
      { label: 'Copy relative path', icon: 'copy', do: { copy: path } },
      { label: 'Insert path into terminal', icon: 'terminal', do: { insert: path } },
    ]
    this.openMenu(items)
  }

  commitMenu(c) {
    this.openMenu([
      { header: c.hash.slice(0, 10) },
      { label: 'Copy commit hash', icon: 'copy', do: { copy: c.hash } },
      { label: 'Copy subject', icon: 'copy', do: { copy: c.subject } },
    ])
  }

  /** Double-clicking a commit: `git switch` to its local branch, else a detached HEAD there. Git refuses what would lose changes. */
  checkout(cx, hash) {
    const c = this.commits.find((x) => x.hash === hash)
    if (!c || !this.info?.repo) return
    const busy = this.agentsHere()[0]
    if (busy) return notify({ title: `Not switching: ${busy.name || busy.address} works in this folder`, body: 'Switching commits would change the files under it.', level: 'warning' })
    const plan = checkoutArgs(c, this.head)
    if (!plan) return notify({ title: `Already on ${this.info.branch}`, level: 'info', timeout: 2000 })
    const key = this.key
    cx.spawn(async (cx) => {
      const r = await exec('git', plan.args, { cwd: this.info.root, on: this.on }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }))
      if (r.code === 0) {
        notify({ title: plan.branch ? `Switched to branch ${plan.branch}` : `Checked out ${hash.slice(0, 7)} · detached HEAD`, level: 'success', timeout: 2500 })
      } else {
        const why = String(r.stderr ?? '').trim().split('\n').filter((l) => l && !l.startsWith('hint:')).slice(0, 3).join('\n')
        notify({ title: `Couldn't check out ${hash.slice(0, 7)}`, body: why, level: 'error' })
      }
      if (this.key === key) this.reload(cx)
    })
  }

  /** A click on a history row; the second of two quick clicks on one row checks it out. */
  clickCommit(cx, hash) {
    const now = Date.now()
    const twice = this.lastClick?.hash === hash && now - this.lastClick.at < 400
    this.lastClick = twice ? null : { hash, at: now }
    if (twice) this.checkout(cx, hash)
    else this.pickCommit(cx, hash)
  }

  filterMenu() {
    const o = logOpts()
    this.openMenu([
      { label: 'Collapse All Merges (First Parent only)', check: o.firstParent, do: { shared: LOG_OPTS, value: { ...o, firstParent: !o.firstParent } } },
      { label: 'Filter by Active Branch', check: o.branch, do: { shared: LOG_OPTS, value: { ...o, branch: !o.branch } } },
    ], 300)
  }

  openMenu(items, width = 240) {
    const h = items.reduce((n, i) => n + (i.sep ? 9 : i.header ? 24 : 28), 12)
    openOverlay({ mod: MOD, kind: 'popup', width, height: h, props: { menu: 'items', items } })
  }

  // ---- comments, and sending them to an agent

  /** Live agents that work in this repository's folder. */
  agentsHere() {
    const { root } = this.info ?? {}
    return terminals().filter((x) => x.state === 'live' && x.program?.agent && root && inside(root, x.cwd) && (x.address.includes('/') ? x.address.split('/')[0] : null) === (this.on ?? null))
  }

  /** Who a review can go to: the agents here, and the manager of the one shown. */
  recipients() {
    const list = this.agentsHere()
    const parent = terminals().find((x) => x.address === this.at?.parent && x.state === 'live')
    return parent && !list.includes(parent) ? [...list, parent] : list
  }

  recipient() {
    const list = this.recipients()
    const picked = shared(TO)?.[this.repoKey]
    return list.find((x) => x.address === picked) ?? list.find((x) => x.address === this.at?.terminal) ?? list[0] ?? null
  }

  recipientMenu() {
    const to = this.recipient()
    this.openMenu([{ header: 'Send the review to' }, ...this.recipients().map((x) => ({
      label: `${x.name || x.program?.name} · ${x.address}`, check: x === to, do: { shared: TO, value: { ...shared(TO), [this.repoKey]: x.address } },
    }))], 280)
  }

  pickRow(r, cx) {
    if (r.k === 'comment') {
      this.draft = { ...r.c, was: r.c }
      this.note.set_value(r.c.text)
    } else {
      const at = this.sel?.mode === 'commit' ? null : pickOf(r)
      if (!at) return
      this.draft = at
      this.note.set_value('')
    }
    this.note.focus()
    cx.notify()
  }

  addComment(cx) {
    const text = this.note.value().trim()
    const { was, ...at } = this.draft ?? {}
    if (!this.draft) return
    const rest = this.notes.filter((c) => !same(c, was))
    this.draft = null
    this.setNotes(text ? [...rest, { ...at, text }] : rest)
    cx.notify()
  }

  sendReview(cx) {
    const to = this.recipient()
    const sent = this.notes
    if (!to || !sent.length || this.sending) return
    const repoKey = this.repoKey
    this.sending = true
    cx.spawn(async (cx) => {
      const r = await hc(['send', to.address, reviewMessage(this.info.root, SCOPE_NAME[this.scope], sent)]).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }))
      this.sending = false
      if (r.code === 0) {
        // Comments written meanwhile stay, and so does another repository's list.
        const gone = new Set(sent.map((c) => JSON.stringify(c)))
        this.setNotes((shared(COMMENTS)?.[repoKey] ?? []).filter((c) => !gone.has(JSON.stringify(c))), repoKey)
        notify({ title: `Review sent to ${to.name || to.program?.name || to.address}`, level: 'success', timeout: 2500 })
      } else notify({ title: "Couldn't send the review", body: String(r.stderr || r.stdout).trim(), level: 'error' })
      cx.notify()
    })
    cx.notify()
  }

  /** Commits what is staged, or everything when nothing is. */
  commitAll(cx) {
    const message = this.message.value().trim()
    if (!message || this.committing || !this.info?.files.length) return
    const { root, groups } = this.info
    const key = this.key
    this.committing = true
    cx.spawn(async (cx) => {
      try {
        for (const args of [...(groups.staged.length ? [] : [['add', '-A']]), ['commit', '-m', message]]) {
          const r = await exec('git', args, { cwd: root, on: this.on })
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim())
        }
        if (this.key === key) this.message.set_value('')
      } catch (e) {
        notify({ title: 'Commit failed', body: String(e?.message ?? e), level: 'error' })
      }
      this.committing = false
      if (this.key === key) { this.sel = null; this.reload(cx) }
      cx.notify()
    })
    cx.notify()
  }

  // ---- the guide: an agent groups the hunks into steps and explains each

  /** Changes when the listed files do, so an old guide shows as such. */
  mark() { return JSON.stringify([this.info.scope, this.list().map((f) => [f.path, f.st, f.n?.add ?? f.add, f.n?.del ?? f.del])]) }

  list() {
    const { scope, extra, groups } = this.info
    return scope === 'local' ? [...groups.staged, ...groups.unstaged, ...groups.untracked] : extra?.files ?? []
  }

  get guideKey() { return `${this.repoKey}|${this.scope}` }

  writeGuide(cx) {
    const { root, extra, files } = this.info
    const id = this.guideKey
    const scope = this.scope
    const on = this.on
    const guide = { status: 'running', mark: this.mark() }
    this.guides.set(id, guide)
    if (this.sel?.mode === 'guide') this.sel = null
    cx.spawn(async (cx) => {
      try {
        let parsed = extra?.parsed
        if (scope !== 'pr') {
          const hasHead = (await exec('git', [...READ, 'rev-parse', '-q', '--verify', 'HEAD'], { cwd: root, on })).code === 0
          const r = await exec('git', [...READ, 'diff', '-M', '--no-color', '--no-ext-diff', '--no-textconv', ...(scope === 'branch' ? [extra.from] : hasHead ? ['HEAD'] : ['--cached'])], { cwd: root, on })
          if (r.code !== 0) throw new Error(r.stderr.trim())
          let text = r.stdout
          for (const f of files.filter((f) => f.x === '?').slice(0, 60)) {
            const body = await readTextFile(joinPath(root, f.path), { on }).catch(() => null)
            if (body && !body.includes('\0')) text += `\n${newFileDiff(f.path, body, 1500)}`
          }
          parsed = parseDiff(text)
        }
        const hunks = hunksOf(parsed)
        if (!hunks.length) throw new Error('There are no text changes to explain.')
        const r = await exec('claude', ['-p', '--model', GUIDE_MODEL, '--tools', '', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--output-format', 'json', '--', guidePrompt(hunks)], { cwd: home(), timeout: 240_000 })
        const reply = r.code === 0 ? JSON.parse(r.stdout) : null
        if (!reply || reply.is_error) throw new Error(String(reply?.result || r.stderr || r.stdout).trim().slice(0, 400))
        Object.assign(guide, parseGuide(reply.result, hunks), { status: 'done', hunks, cost: reply.total_cost_usd })
      } catch (e) {
        Object.assign(guide, { status: 'failed', error: String(e?.message ?? e) })
      }
      cx.notify()
    })
    cx.notify()
  }

  openStep(cx, guide, i) {
    const s = guide.steps[i]
    if (hasCenter()) {
      const id = `guide:${this.guideKey}`
      payloads.set(id, guide)
      return openDoc({ id, kind: 'guide', title: 'Guide', step: i, ...this.origin() }, true)
    }
    this.open(cx, { mode: 'guide', step: i, path: s.title, text: s.text, files: pickHunks(guide.hunks, s.hunks) })
  }

  guideView(t) {
    const g = this.guides.get(this.guideKey)
    const many = this.list().length
    if (g?.status === 'running') return emptyBox(t, 'Writing the guide…', 'You can keep working. It stays here when it is done.')
    if (g?.status !== 'done') {
      return v_flex().size_full().items_center().justify_center().p(24).gap(12)
        .child(icon('route', 20).text_color(t.accent))
        .child(div().max_w(300).text_center().whitespace_normal().text_size(12.5).text_color(t.muted).child(g?.error
          ?? (many ? `${GUIDE_MODEL[0].toUpperCase()}${GUIDE_MODEL.slice(1)} reads the ${SCOPE_NAME[this.scope]} and explains them step by step.` : `No ${SCOPE_NAME[this.scope]} to explain.`)))
        .child(button(t, 'g-guide', g ? 'Try again' : 'Write the guide', (cx) => this.writeGuide(cx), { primary: true, enabled: many > 0 }))
    }
    const old = g.mark !== this.mark()
    return v_flex().id('g-steps').size_full().pb(8).overflow_y_scrollbar()
      .child(v_flex().px(12).py(10).gap(5)
        .child(div().whitespace_normal().text_size(13).font_semibold().child(g.title))
        .child(div().whitespace_normal().text_size(12).text_color(t.muted).child(g.summary))
        .when(old, (el) => el.child(h_flex().pt(4).gap(8).items_center().child(div().flex_1().min_w(0).text_size(11.5).text_color(t.warn).child('The changes moved on since this was written.'))
          .child(button(t, 'g-reguide', 'Rewrite', (cx) => this.writeGuide(cx))))))
      .children(g.steps.map((s, i) => {
        const doc = hasCenter() ? activeDoc() : null
        const on = doc ? doc.id === `guide:${this.guideKey}` && doc.step === i : this.sel?.mode === 'guide' && this.sel.step === i
        return h_flex().id(`g-step-${i}`).min_h(30).flex_none().px(12).py(5).gap(9).items_center().cursor_pointer().bg(on ? t.selected : CLEAR).hover((x) => x.bg(on ? t.selected : t.hover))
          .on_click((_e, cx) => this.openStep(cx, g, i))
          .child(div().w(14).flex_none().text_right().child(mono(t, i + 1)))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(s.title))
          .when(s.key, (el) => el.child(label(t, 'key', t.accent)))
      }))
  }

  // ---- view

  fileRow(t, f, mode, cx) {
    const dir = parentDir(f.path)
    const on = this.isOpen({ path: f.path, mode, sha: f.sha })
    return h_flex().id(`gf-${mode}-${f.path}`).h(26).flex_none().pl(12).pr(10).gap(8).items_center()
      .bg(on ? t.selected : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover))
      .when(on, (el) => el.border_l(2).border_color(t.accent))
      .tooltip(f.orig ? `${f.orig} → ${f.path}` : f.path)
      .on_click((e, cx) => this.pick(cx, { path: f.path, orig: f.orig, mode, sha: f.sha }, e.click_count === 2))
      .on_mouse_down('right', (_e, cx) => { cx.stop_propagation(); this.menuFor(f.path) })
      .child(div().w(14).flex_none().text_center().font_family(MONO).text_size(10.5).font_bold().text_color(ST_COLOR(t, f.st)).child(f.st === '?' ? 'U' : f.st))
      .child(div().flex_none().max_w(220).truncate().text_size(12.5).text_color(t.fg2).child(basename(f.path)))
      .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(11).text_color(t.dim).child(dir === '.' || dir === '/' || !f.path.includes('/') ? '' : dir))
      .when(this.notes.some((c) => c.path === f.path) && mode !== 'commit', (el) => el.child(icon('message-square', 12).text_color(t.accent)))
      .child(f.n ? statBar(t, f.n.add, f.n.del) : f.add !== undefined ? statBar(t, f.add, f.del) : div())
  }

  section(t, title, list, mode, cx) {
    if (!list.length) return []
    return [
      h_flex().px(12).pt(10).pb(4).gap(8).items_center().child(label(t, title)).child(label(t, list.length, t.dim)),
      ...list.map((f) => this.fileRow(t, f, mode, cx)),
    ]
  }

  changes(t, cx) {
    const i = this.info
    const list = (rows) => v_flex().id('g-changes').size_full().pb(8).overflow_y_scrollbar().children(rows)
    if (i.scope !== this.scope) return emptyBox(t, 'Loading…')
    if (this.scope !== 'local') {
      const x = i.extra
      if (x.error) return emptyBox(t, this.scope === 'pr' ? 'No pull request to show' : 'Nothing to compare', x.error)
      if (!x.files.length) return emptyBox(t, 'Nothing changed', `${i.branch} has no changes against ${x.base}`)
      return list([h_flex().px(12).pt(10).pb(4).gap(8).items_center().child(label(t, x.title ?? `Against ${x.base}`)).child(label(t, x.files.length, t.dim)),
        ...x.files.map((f) => this.fileRow(t, f, f.mode, cx))])
    }
    const g = i.groups
    if (!i.files.length) return emptyBox(t, 'Working tree clean', i.upstream ? `${i.branch} · tracking ${i.upstream}` : i.branch)
    return list([...this.section(t, 'Staged', g.staged, 'staged', cx), ...this.section(t, 'Changes', g.unstaged, 'unstaged', cx), ...this.section(t, 'Untracked', g.untracked, 'untracked', cx)])
  }

  history(t, cx) {
    const q = this.q.trim().toLowerCase()
    if (q) {
      const list = this.commits.filter((c) => c.subject.toLowerCase().includes(q) || c.author.toLowerCase().includes(q) || c.hash.startsWith(q) || c.refs.some((r) => r.toLowerCase().includes(q)))
      return v_flex().id('g-found').size_full().overflow_y_scrollbar()
        .children(list.map((c) => this.commitRow(t, c, null, 0, cx)))
        .when(!list.length, (el) => el.child(div().p(20).child(mono(t, 'No commit matches.', 12))))
    }
    const wip = this.info.files.length > 0
    const graph = layoutGraph(this.commits, this.head, wip, { firstParent: this.firstParent })
    const width = X0 * 2 + Math.max(0, graph.lanes - 1) * W
    const rows = wip ? [null, ...graph.rows] : graph.rows
    if (!rows.length) return div().p(20).child(mono(t, 'No commits yet.', 12))
    // A virtual list's rows can't register handlers (they're rebuilt every frame): the list takes the clicks.
    return div().size_full().relative()
      .child(uniform_list('g-graph', rows.length, (i) => rows[i]?.c.hash ?? 'wip', (range) => rows.slice(range.start, range.end).map((r) => r
        ? this.commitRow(t, r.c, r, width, cx)
        : h_flex().id('g-wip').h(H).pr(10).items_center().cursor_pointer().hover((s) => s.bg(t.hover)).tooltip('Uncommitted changes')
          .child(wipCell(t, width))
          .child(div().flex_1().min_w(0).truncate().italic().text_size(12.5).text_color(t.muted).child(`Uncommitted changes (${this.info.files.length})`))))
        .size_full()
        .on_item_click((key, cx) => {
          if (key !== 'wip') return this.clickCommit(cx, key)
          this.view = 'changes'
          save('git.view', 'changes')
          cx.notify()
        })
        .on_item_secondary_click((key) => {
          const c = key !== 'wip' && this.commits.find((x) => x.hash === key)
          if (c) this.commitMenu(c)
        }))
      .child(Scrollbar.vertical('g-graph').absolute().inset_0())
  }

  /** r: the commit's graph row, when it sits in the virtual graph list (whose list handles its clicks). */
  commitRow(t, c, r, width, cx) {
    const sel = this.commit === c.hash
    return h_flex().id(`c-${c.hash}`).h(H).flex_none().pr(10).items_center().cursor_pointer()
      .when(!r, (el) => el.pl(12))
      .bg(sel ? t.selected : CLEAR).hover((s) => s.bg(sel ? t.selected : t.hover))
      .tooltip(`${c.hash.slice(0, 10)} · ${c.author} · ${new Date(c.time).toISOString().replace('T', ' ').slice(0, 16)}\n${'Double-click to check out'}`)
      .when(!r, (el) => el
        .on_click((e, cx) => (e.click_count === 2 ? this.checkout(cx, c.hash) : this.pickCommit(cx, c.hash)))
        .on_mouse_down('right', (_e, cx) => { cx.stop_propagation(); this.commitMenu(c) }))
      .when(Boolean(r), (el) => el.child(graphCell(t, r, width, c.hash === this.head)))
      .when(!r, (el) => el.child(div().w(56).mr(8).flex_none().font_family(MONO).text_size(11).text_color(t.dim).child(c.hash.slice(0, 7))))
      .children(refBadges(t, c.refs))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(c.parents.length > 1 ? t.muted : t.fg2).child(c.subject))
      .child(div().w(64).ml(10).flex_none().truncate().text_right().font_family(MONO).text_size(11).text_color(t.dim).child(c.author))
      .child(div().w(34).flex_none().text_right().font_family(MONO).text_size(11).text_color(t.dim).child(ago(c.time)))
  }

  isDraft(r) {
    const d = this.draft
    if (!d || r.k === 'comment') return false
    const at = pickOf(r)
    return at?.path === d.path && at.side === d.side && at.line === d.line
  }

  diffPanel(t, cx) {
    const sel = this.sel
    return v_flex().size_full().min_h(0).bg(t.surface)
      .child(h_flex().h(34).flex_none().px(8).gap(8).items_center().border_b(1).border_color(t.border)
        .child(iconButton(t, 'g-back', 'back', this.detail ? 'Back to commit' : 'Close', (_e, cx) => { this.sel = null; this.draft = null; cx.notify() }, { size: 24, glyph: 13 }))
        .child(div().flex_none().max_w(200).truncate().text_size(12.5).font_semibold().child(sel.mode === 'guide' ? sel.path : basename(sel.path)))
        .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(11).text_color(t.dim)
          .child(sel.mode === 'commit' ? `${sel.sha.slice(0, 7)} · ${sel.path}` : sel.mode === 'guide' || !sel.path.includes('/') ? '' : parentDir(sel.path)))
        .child(this.ghost(t, 'g-split', 'split', 'Split', this.split, (cx) => this.setSplit(!this.split, cx)))
        .child(this.ghost(t, 'g-wrap', 'wrap', 'Wrap', this.wrap, (cx) => { this.wrap = !this.wrap; save('git.wrap', this.wrap); cx.notify() })))
      .child(this.diffBody(t))
  }

  /** The step's text, the diff and the comment box. */
  diffBody(t) {
    const sel = this.sel
    if (this.drawn !== JSON.stringify(this.notes)) this.redraw()
    return v_flex().flex_1().min_h(0)
      .when(Boolean(sel.text), (el) => el.child(div().flex_none().px(12).py(8).border_b(1).border_color(t.border).whitespace_normal().text_size(12.5).text_color(t.muted).child(sel.text)))
      .child(div().flex_1().min_h(0).relative()
        .child(this.rows.length ? diffView(t, 'gd', this.rows, { split: this.split, wrap: this.wrap, isPicked: (r) => this.isDraft(r), onPick: (r, cx) => this.pickRow(r, cx) }) : div().p(16).child(mono(t, this.diffNote ?? 'Loading diff…', 12))))
      .when(Boolean(this.draft), (el) => el.child(this.composer(t)))
  }

  composer(t) {
    const d = this.draft
    const stop = (cx) => { this.draft = null; cx.notify() }
    return v_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.accent).bg(t.surface)
      .on_key_down((e, cx) => { if (e.key === 'escape') { cx.stop_propagation(); stop(cx) } })
      .child(mono(t, `${basename(d.path)}:${d.line}${d.side === 'old' ? ' (removed)' : ''}`, 11, t.muted))
      .child(div().rounded(7).border_1().border_color(t.line2).bg(t.background).px(9).py(6).on_mouse_down('left', (_e, cx) => cx.stop_propagation())
        .child(Textarea.new(this.note).w_full().text_size(12.5).text_color(t.foreground)))
      .child(h_flex().gap(8).justify_end()
        .when(Boolean(d.was), (el) => el.child(button(t, 'g-nd', 'Delete', (cx) => { this.draft = null; this.setNotes(this.notes.filter((c) => !same(c, d.was))); cx.notify() })))
        .child(button(t, 'g-nc', 'Cancel', stop))
        .child(button(t, 'g-na', d.was ? 'Save' : 'Add comment', (cx) => this.addComment(cx), { primary: true })))
  }

  /** Sending the review, and committing local changes. */
  footer(t) {
    const n = this.notes.length
    const to = n ? this.recipient() : null
    const commit = this.scope === 'local' && this.view === 'changes' && this.info.files.length > 0
    if (!n && !commit) return null
    const ready = Boolean(this.message.value().trim()) && !this.committing
    return v_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
      .when(n > 0, (el) => el.child(h_flex().gap(8).items_center()
        .child(h_flex().id('g-to').flex_1().min_w(0).h(28).px(9).gap(6).items_center().rounded(7).border_1().border_color(t.line2).text_size(12).text_color(to ? t.foreground : t.dim)
          .when(Boolean(to), (x) => x.cursor_pointer().hover((s) => s.bg(t.hover)).tooltip('Pick who gets the review').on_click(() => this.recipientMenu()))
          .child(icon('user', 12).text_color(t.dim)).child(div().flex_1().min_w(0).truncate().child(to ? to.name || `${to.program?.name} · ${to.address}` : 'No agent works here')))
        .child(button(t, 'g-send', this.sending ? 'Sending…' : `Send review · ${n}`, (cx) => this.sendReview(cx), { primary: true, glyph: 'send', enabled: Boolean(to) && !this.sending }))))
      .when(commit, (el) => el.child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).h(28).px(9).rounded(7).border_1().border_color(t.line2).bg(t.background).on_mouse_down('left', (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.message).h_full().text_size(12).text_color(t.foreground)))
        .child(button(t, 'g-commit', this.committing ? 'Committing…' : this.info.groups.staged.length ? 'Commit staged' : 'Commit all', (cx) => this.commitAll(cx), { enabled: ready }))))
  }

  ghost(t, id, name, text, on, onClick) {
    return h_flex().id(id).h(26).px(8).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
      .font_family(MONO).text_size(11).font_medium().text_color(on ? t.accent : t.muted).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => onClick(cx))
      .child(icon(name, 13)).child(text.toUpperCase())
  }

  commitPanel(t, cx) {
    const d = this.detail
    if (!d) return div().p(16).child(mono(t, 'Loading commit…', 12))
    const [subject, ...rest] = d.message.split('\n')
    const body = rest.join('\n').trim()
    const add = d.files.reduce((n, f) => n + (f.add ?? 0), 0)
    const del = d.files.reduce((n, f) => n + (f.del ?? 0), 0)
    const kv = (k, v) => h_flex().gap(10).items_center().child(div().w(66).flex_none().text_color(t.dim).child(k)).child(v)
    return v_flex().size_full().min_h(0).bg(t.surface)
      .child(v_flex().flex_none().max_h(260).px(14).py(12).gap(8).border_b(1).border_color(t.border).overflow_y_scrollbar()
        .child(h_flex().gap(8).items_start()
          .child(div().flex_1().min_w(0).text_size(13).font_medium().text_color(t.foreground).child(subject))
          .child(iconButton(t, 'g-dclose', 'x', 'Close', (_e, cx) => { this.commit = null; this.detail = null; cx.notify() }, { size: 22, glyph: 12 })))
        .when(Boolean(body), (el) => el.child(div().text_size(12.5).text_color(t.muted).whitespace_normal().child(body)))
        .when(d.refs.length > 0, (el) => el.child(h_flex().flex_wrap().gap(4).children(refBadges(t, d.refs))))
        .child(v_flex().gap(4).font_family(MONO).text_size(11.5).text_color(t.fg2)
          .children([
            kv('commit', div().id('g-hash').text_color(t.accent).cursor_pointer().tooltip('Copy').on_click((_e, cx) => cx.write_to_clipboard(d.hash)).child(d.hash.slice(0, 12))),
            kv('author', div().truncate().child(`${d.author} <${d.email}>`)),
            kv('date', div().child(`${new Date(d.time).toISOString().replace('T', ' ').slice(0, 16)} · ${ago(d.time)} ago`)),
            kv('parents', h_flex().gap(8).children(d.parents.map((p) => div().id(`g-p-${p}`).text_color(t.accent).cursor_pointer().on_click((_e, cx) => this.pickCommit(cx, p)).child(p.slice(0, 7))))),
            kv('changes', div().child(`${d.files.length} files · +${add} −${del}`)),
          ])))
      .child(h_flex().px(12).pt(10).pb(4).gap(8).child(label(t, 'Files')).child(label(t, d.files.length, t.dim)))
      .child(v_flex().id('g-dfiles').flex_1().min_h(0).overflow_y_scrollbar()
        .children(d.files.map((f) => this.fileRow(t, { ...f, sha: d.hash }, 'commit', cx))))
  }

  /** The sub-agent on show, with a way back to the focused terminal. */
  agentChip(t) {
    const a = this.at
    if (!a?.parent) return null
    return h_flex().id('g-agent').h(22).pl(8).pr(a.kept ? 3 : 8).gap(4).flex_none().items_center().rounded(6).bg(t.accent + '1f').text_size(11.5).text_color(t.accent)
      .tooltip(`Showing ${a.name}'s workspace`)
      .child(div().max_w(150).truncate().child(a.name))
      .when(a.kept, (el) => el.child(iconButton(t, 'g-leave', 'x', 'Back to the focused terminal', () => leave(), { size: 18, glyph: 11 })))
  }

  render(cx) {
    this.sync(cx)
    const opts = logOpts()
    if (this.info?.repo && this.logKey !== JSON.stringify(opts)) this.reload(cx)
    const t = palette()
    const zoom = settings().zoom ?? 1
    const root = v_flex().id('factory-changes').size_full().min_h(0).overflow_hidden().rounded(10).border_1().border_color(t.border).bg(t.background).text_color(t.foreground).text_size(12.5)
    const chip = this.agentChip(t)
    const close = iconButton(t, 'g-hide', 'x', 'Close this pane', () => run('layout.hide', { id: 'panel' }))
    const alone = (...box) => root.child(h_flex().h(40).flex_none().pl(12).pr(8).items_center().when(Boolean(chip), (el) => el.child(chip)).child(div().flex_1()).child(close)).child(div().flex_1().min_h(0).child(emptyBox(t, ...box)))
    if (!this.cwd) return alone('No folder', 'Focus a terminal in a repository')
    if (this.error && !this.info?.repo) return alone(this.on ? `Can't reach ${this.on}` : 'Git failed', this.error)
    if (!this.info) return alone('Loading repository…')
    if (!this.info.repo) return alone('Not a git repository', this.on ? this.cwd : tildify(this.cwd, home()))
    const i = this.info
    const bottom = this.sel ? this.diffPanel(t, cx) : this.commit && this.view === 'history' ? this.commitPanel(t, cx) : null
    const list = this.list()
    const sum = (k) => list.reduce((n, f) => n + (f.n?.[k] ?? f[k] ?? 0), 0)
    const pill = (id, on, tip, onClick) => h_flex().id(id).h(24).px(9).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
      .font_family(MONO).text_size(11).font_medium().bg(on ? t.selected : CLEAR).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .when(Boolean(tip), (el) => el.tooltip(tip)).on_click((_e, cx) => onClick(cx))
    const tab = (id, text, n) => pill(`g-tab-${id}`, this.view === id, null, (cx) => {
      if (this.view === id) return
      this.view = id
      this.sel = null
      this.draft = null
      save('git.view', id)
      cx.notify()
    }).child(text.toUpperCase()).when(n !== undefined, (el) => el.child(div().text_color(t.dim).child(String(n))))
    const foot = this.view === 'history' ? null : this.footer(t)
    return root
      .on_size_change((size, cx) => { this.height = size.height / zoom; cx.notify() })
      .on_window_mouse_move((e, cx) => {
        if (!this.drag) return
        if (e.pressed_button !== 'left') { this.drag = null; return }
        this.bottomH = Math.max(160, this.drag.h - (e.position.y - this.drag.y) / zoom)
        cx.notify()
      })
      .on_window_mouse_up('left', () => { if (this.drag) { this.drag = null; save('git.bottomH', this.bottomH) } })
      .child(h_flex().h(40).flex_none().pl(12).pr(8).gap(8).items_center()
        .child(chip ?? div().id('g-root').min_w(0).truncate().text_size(13).font_semibold().tooltip(i.root).child(basename(i.root)))
        .child(h_flex().id('g-branch').h(22).min_w(0).px(7).gap(5).items_center().rounded(6).border_1().border_color(t.line2)
          .font_family(MONO).text_size(11).text_color(t.muted).tooltip(`${i.branch}\n${i.upstream ? `tracking ${i.upstream}` : 'no upstream'}\n${i.root}`)
          .child(icon('branch', 12).text_color(t.accent)).child(div().min_w(0).max_w(180).truncate().child(i.branch)))
        .when(Boolean(i.upstream) && (i.ahead > 0 || i.behind > 0), (el) => el.child(div().id('g-ab').flex_none().font_family(MONO).text_size(11).text_color(t.muted)
          .tooltip(`${i.ahead} ahead, ${i.behind} behind`).child(`↑${i.ahead} ↓${i.behind}`)))
        .when(Boolean(this.on), (el) => el.child(mono(t, this.on, 11, t.muted)))
        .child(div().flex_1())
        .child(iconButton(t, 'g-refresh', 'refresh', 'Refresh', (_e, cx) => { this.pr = null; this.reload(cx) })).child(close))
      .child(h_flex().h(34).flex_none().px(8).gap(2).items_center()
        .child(tab('changes', 'Changes', i.scope === this.scope ? list.length : undefined))
        .child(tab('history', 'History', this.commits.length >= LOG_LIMIT ? `${LOG_LIMIT}+` : this.commits.length))
        .child(tab('guide', 'Guide')))
      .child(h_flex().h(38).flex_none().px(8).gap(2).items_center().border_b(1).border_color(t.border)
        .children(this.view === 'history'
          ? [h_flex().flex_1().min_w(0).h(26).px(8).gap(6).items_center().rounded(6).border_1().border_color(t.line2)
              .child(icon('search', 13).text_color(t.dim))
              .child(div().flex_1().min_w(0).h_full().on_mouse_down('left', (_e, cx) => cx.stop_propagation()).child(Input.new(this.filterInput).h_full().text_size(12).text_color(t.foreground))),
            iconButton(t, 'g-filter', 'filter', 'History filters', () => this.filterMenu(), { on: opts.firstParent || opts.branch })]
          : [h_flex().p(1).gap(1).flex_none().rounded(7).border_1().border_color(t.line2)
              .children(SCOPES.map(([id, text, tip]) => pill(`g-scope-${id}`, this.scope === id, tip, (cx) => this.setScope(id, cx)).h(22).child(text))),
            div().flex_1(),
            h_flex().pr(6).gap(6).font_family(MONO).text_size(11).child(div().text_color(t.add).child(`+${sum('add')}`)).child(div().text_color(t.del).child(`−${sum('del')}`))]))
      .child(div().flex_1().min_h(80).relative()
        .child(this.view === 'changes' ? this.changes(t, cx) : this.view === 'guide' ? this.guideView(t) : this.history(t, cx)))
      .when(Boolean(bottom), (el) => el
        .child(div().id('g-split-h').h(5).flex_none().cursor_row_resize().border_t(1).border_color(t.border).hover((s) => s.border_color(t.accent))
          .on_mouse_down('left', (e, cx) => { cx.stop_propagation(); this.drag = { y: e.position.y, h: this.bottomH } }))
        .child(div().h(Math.min(this.bottomH, Math.max(160, (this.height ?? 800) - 260))).flex_none().min_h(0).child(bottom)))
      .when(Boolean(foot), (el) => el.child(foot))
  }
}
