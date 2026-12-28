// Unified diff → files → hunks → lines with old/new numbers.

export function parseDiff(text) {
  const files = []
  let f = null
  let h = null
  let o = 0
  let n = 0
  const start = () => {
    f = { from: '', to: '', hunks: [], binary: false, note: [], add: 0, del: 0 }
    files.push(f)
    h = null
  }
  for (const line of String(text).split('\n')) {
    if (line.startsWith('diff --git')) {
      start()
      const m = line.match(/^diff --git a\/(.*) b\/(.*)$/)
      if (m) {
        f.from = m[1]
        f.to = m[2]
      }
      continue
    }
    if (!f && (line.startsWith('--- ') || line.startsWith('@@'))) start()
    if (!f) continue
    if (line.startsWith('--- ') && !h) f.from = line.slice(4).replace(/\t$/, '').replace(/^a\//, '')
    else if (line.startsWith('+++ ') && !h) f.to = line.slice(4).replace(/\t$/, '').replace(/^b\//, '')
    else if (line.startsWith('@@')) {
      const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
      o = m ? Number(m[1]) : 0
      n = m ? Number(m[2]) : 0
      h = { header: line, lines: [] }
      f.hunks.push(h)
    } else if (line.startsWith('Binary files')) f.binary = true
    else if (h) {
      if (line.startsWith('+')) {
        h.lines.push({ t: 'add', n: n++, s: line.slice(1) })
        f.add++
      } else if (line.startsWith('-')) {
        h.lines.push({ t: 'del', o: o++, s: line.slice(1) })
        f.del++
      } else if (line.startsWith(' ')) h.lines.push({ t: 'ctx', o: o++, n: n++, s: line.slice(1) })
    } else if (/^(new|deleted) file mode|^rename (from|to)|^similarity index/.test(line)) f.note.push(line)
  }
  return files
}

/** Rows for a side-by-side view: [left, right], deletions paired with the additions that follow. */
export function pairRows(hunk) {
  const rows = []
  let dels = []
  let adds = []
  const flush = () => {
    const k = Math.max(dels.length, adds.length)
    for (let i = 0; i < k; i++) rows.push([dels[i] ?? null, adds[i] ?? null])
    dels = []
    adds = []
  }
  for (const l of hunk.lines) {
    if (l.t === 'del') dels.push(l)
    else if (l.t === 'add') adds.push(l)
    else {
      flush()
      rows.push([l, l])
    }
  }
  flush()
  return rows
}
