/** The items that hold every typed word, in order; names that start with the text come first. */
export function search(items, text) {
  const q = text.trim().toLowerCase(), words = q.split(/\s+/).filter(Boolean)
  const hits = items.filter((x) => { const hay = `${x.label} ${x.words ?? ''}`.toLowerCase(); return words.every((w) => hay.includes(w)) })
  if (!q) return hits
  const starts = (x) => (x.label.toLowerCase().startsWith(q) ? 0 : 1)
  return hits.map((x, i) => [x, i]).sort((a, b) => starts(a[0]) - starts(b[0]) || a[1] - b[1]).map(([x]) => x)
}

/** The first row to draw so that row `at` is among the `size` drawn. */
export const windowStart = (at, count, size, from) => Math.max(0, Math.min(Math.max(at - size + 1, Math.min(from, at)), count - size))
