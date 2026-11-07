// The three capture pipelines the toolbar button can run, in the order the
// mode button cycles through them.
export const MODES = {
  ai: { chip: '🛡️ Deep scan', icon: '🛡️', name: 'deep scan' },
  lens: { chip: '🔎 Web scan', icon: '🌐', name: 'web scan' },
  screen: { chip: '🖥️ Screen share', icon: '🖥️', name: 'screen share' }
}
export const MODE_ORDER = ['ai', 'lens', 'screen']
export const nextMode = (mode) => MODE_ORDER[(MODE_ORDER.indexOf(mode) + 1) % MODE_ORDER.length]
