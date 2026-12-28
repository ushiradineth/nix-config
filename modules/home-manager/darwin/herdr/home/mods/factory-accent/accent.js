// The accent colors offered in Settings > Look (option "accent" of layouts/herdr-factory.json).
export const ACCENTS = { orange: '#ee6018', blue: '#4c8dff', green: '#3fb56b', violet: '#9b7bff', pink: '#ee5a9b' }

/** "#abc", "aabbcc" and the like as "#rrggbb", else null. */
export function parseHex(text) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((text ?? '').trim())
  if (!m) return null
  return `#${(m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]).toLowerCase()}`
}

const channel = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
/** Black or white text, whichever reads better on the color. */
export function textOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16) / 255))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#0a0a0a' : '#ffffff'
}

/** The theme file's text with this accent. */
export function withAccent(text, hex) {
  const theme = JSON.parse(text), on = textOn(hex)
  theme.cursor = hex
  Object.assign(theme.colors, { accent: hex, accent_foreground: on, solid: hex, solid_foreground: on })
  return JSON.stringify(theme, null, 2) + '\n'
}
