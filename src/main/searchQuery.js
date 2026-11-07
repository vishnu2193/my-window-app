// Google starts dropping terms well before its hard limit, and a full screen
// of OCR text is mostly noise anyway — keep the query to roughly one question.
const MAX_QUERY_CHARS = 220

// Turns a full screen of OCR output into a single sensible Google query.
// OCR of a whole desktop picks up menus, clocks and toolbars, so lines that
// can't be part of a question are dropped first; a line that actually ends in
// "?" wins outright, otherwise the longest prose lines are joined.
export function buildSearchQuery(text) {
  const lines = String(text || '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    // Short fragments and lines that are mostly punctuation/symbols are OCR
    // noise from window chrome, never the question on screen.
    .filter((line) => line.length >= 12 && /[a-z]{3}/i.test(line))
    .filter((line) => line.replace(/[^a-z0-9 ]/gi, '').length / line.length > 0.6)

  if (!lines.length) return ''

  const question = lines.find((line) => line.includes('?'))
  const chosen = question ? [question] : [...lines].sort((a, b) => b.length - a.length).slice(0, 2)

  const query = chosen.join(' ').replace(/\s+/g, ' ').trim()
  if (query.length <= MAX_QUERY_CHARS) return query
  // Cut on a word boundary so the query never ends mid-word.
  return query.slice(0, MAX_QUERY_CHARS).replace(/\s+\S*$/, '')
}
