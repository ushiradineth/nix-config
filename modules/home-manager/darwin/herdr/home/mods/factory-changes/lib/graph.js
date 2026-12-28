// Commit graph lanes, Fork style: every commit sits in a lane, edges run to its parents' lanes.
// Lanes never shift sideways; a lane is freed when its commit is reached and reused later.

export const WIP = -1

/**
 * @param commits newest first, each { hash, parents }
 * @param head the HEAD commit, for the uncommitted-changes lane
 * @param wip whether to reserve a dashed lane from "uncommitted changes" down to HEAD
 * @param firstParent follow first parents only (`git log --first-parent`): merges draw no edge to what they merged
 */
export function layoutGraph(commits, head, wip, { firstParent = false } = {}) {
  const lanes = []
  const colors = []
  let seq = 0
  if (wip && head) {
    lanes.push(head)
    colors.push(WIP)
  }
  const rows = []
  let maxLanes = lanes.length
  for (const c of commits) {
    const before = lanes.slice()
    const beforeColors = colors.slice()
    let col = lanes.indexOf(c.hash)
    if (col === -1) {
      col = lanes.indexOf(null)
      if (col === -1) {
        col = lanes.length
        lanes.push(null)
      }
      colors[col] = seq++
    } else if (colors[col] === WIP) colors[col] = seq++
    for (let j = 0; j < lanes.length; j++) if (j !== col && lanes[j] === c.hash) lanes[j] = null
    const color = colors[col]
    const parentCols = []
    if (c.parents.length === 0) lanes[col] = null
    else {
      lanes[col] = c.parents[0]
      parentCols.push(col)
      for (const p of firstParent ? [] : c.parents.slice(1)) {
        let k = lanes.indexOf(p)
        if (k === -1) {
          k = lanes.findIndex((x, i) => x === null && i !== col)
          if (k === -1) {
            k = lanes.length
            lanes.push(null)
          }
          lanes[k] = p
          colors[k] = seq++
        }
        parentCols.push(k)
      }
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop()
    maxLanes = Math.max(maxLanes, before.length, lanes.length, col + 1)
    rows.push({ c, col, color, before, beforeColors, parentCols, afterColors: colors.slice() })
  }
  return { rows, lanes: Math.min(maxLanes, 16) }
}
