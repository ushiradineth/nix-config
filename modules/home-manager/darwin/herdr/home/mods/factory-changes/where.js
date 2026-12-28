// Which agent the side panels show, and where it works. The same file in every factory mod that needs it
// (tests/where.test.mjs keeps the copies equal): a mod can't import another mod's files.
//
// showAgent() puts a sub-agent in its manager's pane for now (focused().shown). One can also open as a peek
// (a terminal link), and a click on the panel closes that. The bar with the
// Files and Changes buttons calls track(), which keeps the last one opened in VIEW, so the panels stay with
// it until another is opened, the tab changes, or it is dismissed.
import { checking, focused, layout, panes, run, spaces, terminals, shared, setShared } from 'herdr'

const VIEW = 'factory.view' // { tab, terminal, name, cwd }
const machineOf = (address) => (address?.includes('/') ? address.split('/')[0] : null)
const nameOf = (t) => t?.name || t?.program?.name || t?.address
const activeTab = () => focused()?.tab ?? spaces().find((s) => s.active)?.tabs.find((x) => x.active)?.id ?? null

export function here() {
  const space = spaces().find((s) => s.active)
  const f = focused()
  const tab = activeTab()
  const all = terminals()
  const live = (address) => all.find((t) => t.address === address && t.state === 'live')
  const peeked = f && f.pane === null ? f.terminal : null
  const kept = shared(VIEW)?.tab === tab ? shared(VIEW) : null
  const sub = live(peeked ?? f?.shown ?? kept?.terminal)
  if (sub?.cwd) return { terminal: sub.address, name: nameOf(sub), parent: sub.parent ?? null, kept: !peeked, tab, on: machineOf(sub.address), cwd: sub.cwd }
  // A task whose agent is gone still has its folder.
  if (kept?.cwd) return { terminal: null, name: kept.name, parent: kept.parent ?? kept.name, kept: true, tab, on: machineOf(kept.terminal), cwd: kept.cwd }
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null
  const own = live(f?.terminal)
  return { terminal: own?.address ?? null, name: own ? nameOf(own) : null, parent: null, kept: false, tab, on: space?.machine ?? null, cwd: pane?.cwd || f?.cwd || space?.folder || null }
}

/** Keeps the sub-agent being peeked at. Call it on render from a part that is always on show. */
export function track() {
  const f = focused()
  if (!f || checking()) return
  const kept = shared(VIEW)
  const sub = f.pane === null && terminals().find((x) => x.address === f.terminal && x.parent)
  if (sub) {
    if (kept?.terminal !== sub.address || kept.tab !== f.tab) setShared(VIEW, { tab: f.tab, terminal: sub.address, name: nameOf(sub), parent: sub.parent, cwd: sub.cwd })
  } else if (kept && f.tab && kept.tab !== f.tab) setShared(VIEW, null)
}

/** Shows a workspace in the Files or Changes panel. */
export function view({ terminal = null, parent = null, name, cwd }, child = 'changes') {
  setShared(VIEW, { tab: activeTab(), terminal, parent, name, cwd })
  run('layout.select', { stack: 'panel-body', child })
  run('layout.show', { id: 'panel' })
}

/** Back to the focused terminal, and to the pane's own one when a sub-agent took its place. */
export function leave() {
  setShared(VIEW, null)
  const f = focused()
  if (f?.shown && f.pane) run('terminal.show', { pane: f.pane })
}

/** Shows an agent in the center: a sub-agent takes the place of the agent that started it. */
export function showAgent(address) {
  const all = terminals()
  let top = address
  const seen = new Set()
  while (top && !seen.has(top) && !panes().some((p) => p.terminal === top)) {
    seen.add(top)
    top = all.find((x) => x.address === top)?.parent
  }
  const pane = panes().find((p) => p.terminal === top)
  if (!pane) return run('terminal.peek', { terminal: address })
  const space = spaces().find((s) => s.tabs.some((x) => x.id === pane.tab))
  if (space && !space.active) run('space.select', { id: space.id })
  run('tab.select', { id: pane.tab })
  run('pane.focus', { pane: pane.pane })
  setShared(VIEW, null)
  run('terminal.show', top === address ? { pane: pane.pane } : { terminal: address, pane: pane.pane })
  if (find(layout(), 'main-stack') && centerShows() !== 'work') showTerminal()
}

// ---- the center: files and diffs open as tabs beside the session's terminal (layout herdr-factory)

const DOCS = 'factory.docs' // Herdr tab → { active, list: [doc] }
export const find = (node, id) => (node?.id === id ? node : (node?.children ?? []).reduce((hit, c) => hit ?? find(c, id), null))
/** Whether the shown layout has a center to open documents in. */
export const hasCenter = () => Boolean(find(layout(), 'viewer'))
/** What the center shows: work (the terminal), viewer or factory. */
export const centerShows = () => find(layout(), 'main-stack')?.active ?? null
export const docs = () => shared(DOCS)?.[activeTab()] ?? { active: null, list: [] }
export const activeDoc = () => (centerShows() === 'viewer' ? docs().list.find((d) => d.id === docs().active) ?? null : null)

function setDocs(next) {
  const ids = new Set(spaces().flatMap((s) => s.tabs.map((x) => x.id)))
  const all = Object.fromEntries(Object.entries(shared(DOCS) ?? {}).filter(([id]) => ids.has(id)))
  setShared(DOCS, { ...all, [activeTab()]: next })
}

/** Opens a document. One click reuses the preview tab; `pin` keeps the tab. */
export function openDoc(doc, pin = false) {
  const { list } = docs()
  const at = list.findIndex((d) => d.id === doc.id)
  const preview = list.findIndex((d) => !d.pinned)
  const next = { ...doc, pinned: pin || Boolean(list[at]?.pinned) }
  setDocs({ active: doc.id, list: at >= 0 ? list.map((d, i) => (i === at ? next : d)) : preview >= 0 ? list.map((d, i) => (i === preview ? next : d)) : [...list, next] })
  run('layout.select', { stack: 'main-stack', child: 'viewer' })
}
export const showTerminal = () => run('layout.select', { stack: 'main-stack', child: 'work' })
export function showDoc(id) {
  setDocs({ ...docs(), active: id })
  run('layout.select', { stack: 'main-stack', child: 'viewer' })
}
export const pinDoc = (id) => setDocs({ ...docs(), list: docs().list.map((d) => (d.id === id ? { ...d, pinned: true } : d)) })
export function closeDoc(id = docs().active) {
  const { active, list } = docs()
  const i = list.findIndex((d) => d.id === id)
  if (i < 0) return
  const rest = list.filter((d) => d.id !== id)
  setDocs({ active: active === id ? (rest[i] ?? rest[i - 1])?.id ?? null : active, list: rest })
  if (!rest.length && centerShows() === 'viewer') showTerminal()
}
