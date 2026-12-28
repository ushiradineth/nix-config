// Parsers for git's machine output.

export const LOG_FORMAT = '%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e'

/** The history's `git log`: every ref, or HEAD only (`branch`); `firstParent` collapses merges. */
export function logArgs({ firstParent = false, branch = false } = {}, limit) {
  return ['log', branch ? 'HEAD' : '--all', ...(firstParent ? ['--first-parent'] : []), '--date-order', `-n${limit}`, '--decorate=full', `--format=${LOG_FORMAT}`]
}

export function parseStatusZ(out) {
  const tokens = String(out).split('\0')
  const files = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (!t) continue
    const x = t[0]
    const y = t[1]
    const path = t.slice(3)
    if (x === 'R' || x === 'C') {
      files.push({ path, x, y, orig: tokens[i + 1] })
      i++
    } else files.push({ path, x, y })
  }
  return files
}

export function parseNumstatZ(out) {
  const tokens = String(out).split('\0')
  const rows = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (!t) continue
    const [a, d, p] = t.split('\t')
    const add = a === '-' ? null : Number(a)
    const del = d === '-' ? null : Number(d)
    if (p === '') {
      rows.push({ path: tokens[i + 2], orig: tokens[i + 1], add, del })
      i += 2
    } else rows.push({ path: p, add, del })
  }
  return rows
}

export function parseLog(out) {
  return String(out)
    .split('\x1e')
    .map((r) => r.replace(/^\n/, ''))
    .filter(Boolean)
    .map((r) => {
      const [hash, parents, author, email, at, refs, subject] = r.split('\x1f')
      return {
        hash,
        parents: parents ? parents.split(' ') : [],
        author,
        email,
        time: Number(at) * 1000,
        refs: refs ? refs.split(', ').filter(Boolean) : [],
        subject: subject ?? '',
      }
    })
}

export function groupChanges(files, staged, unstaged) {
  const find = (list, p) => list.find((r) => r.path === p)
  const out = { staged: [], unstaged: [], untracked: [] }
  for (const f of files) {
    if (f.x === '?') {
      out.untracked.push({ path: f.path, st: '?' })
      continue
    }
    const conflict = f.x === 'U' || f.y === 'U'
    if (f.x !== ' ' && !conflict) out.staged.push({ path: f.path, st: f.x, orig: f.orig, n: find(staged, f.path) })
    if (f.y !== ' ' || conflict) out.unstaged.push({ path: f.path, st: conflict ? 'U' : f.y, n: find(unstaged, f.path) })
  }
  return out
}

/**
 * What double-clicking a commit in the history runs: `git switch` to its local branch when it
 * has one, else a detached HEAD at it; null when HEAD is already there on a branch.
 * `commit.refs` as `--decorate=full` prints them.
 */
export function checkoutArgs(commit, head) {
  const refs = commit.refs ?? []
  if (commit.hash === head && refs.some((r) => r.startsWith('HEAD -> '))) return null
  const branch = refs.find((r) => r.startsWith('refs/heads/'))?.slice(11) ?? null
  if (branch) return { args: ['switch', branch], branch }
  if (commit.hash === head) return null
  return { args: ['switch', '--detach', commit.hash], branch: null }
}

/** `%D` with --decorate=full → badges. Remote HEAD pointers are dropped. */
export function parseRefs(refs) {
  const out = []
  for (const r of refs) {
    if (r.startsWith('HEAD -> ')) out.push({ kind: 'head', name: r.slice(8).replace('refs/heads/', '') })
    else if (r === 'HEAD') out.push({ kind: 'head', name: 'HEAD' })
    else if (r.startsWith('tag: ')) out.push({ kind: 'tag', name: r.slice(5).replace('refs/tags/', '') })
    else if (r.startsWith('refs/remotes/')) {
      const name = r.slice(13)
      if (!name.endsWith('/HEAD')) out.push({ kind: 'remote', name })
    } else if (r.startsWith('refs/heads/')) out.push({ kind: 'branch', name: r.slice(11) })
    else if (r === 'refs/stash') out.push({ kind: 'stash', name: 'stash' })
    else out.push({ kind: 'branch', name: r })
  }
  return out
}
