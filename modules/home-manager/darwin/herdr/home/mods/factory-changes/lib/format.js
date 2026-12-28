// Pure helpers: no Herdr or GPUI imports, so tests run them under Node.

export const basename = (p) => String(p ?? '').replace(/\/+$/, '').split('/').pop() || '/'
export const parentDir = (p) => {
  const s = String(p).replace(/\/+$/, '')
  const i = s.lastIndexOf('/')
  return i <= 0 ? '/' : s.slice(0, i)
}
export const joinPath = (root, rel) => (rel ? `${root.replace(/\/+$/, '')}/${rel}` : root)
export const inside = (root, p) => p === root || String(p ?? '').startsWith(`${root}/`)
export const tildify = (p, home) => (home && p && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p ?? '')

export function ago(t, now = Date.now()) {
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.round(m / 60)
  if (h < 48) return `${h}h`
  const d = Math.round(h / 24)
  if (d < 60) return `${d}d`
  const mo = Math.round(d / 30)
  return mo < 24 ? `${mo}mo` : `${Math.round(d / 365)}y`
}
