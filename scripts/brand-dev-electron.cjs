// `npm run dev` launches node_modules/electron/dist/electron.exe directly, and
// Windows takes the taskbar/Task Manager name and icon from that binary's own
// resources — which say "Electron". app.setName() and the BrowserWindow icon
// only cover the window itself, so dev still looked like Electron.
//
// Stamping the dev binary's resources makes development match the packaged
// app. Only affects the local copy in node_modules; `npm install` restores the
// stock binary, and this runs again automatically via the `predev` script.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const PRODUCT_NAME = 'Defender Pro'
const COMPANY_NAME = 'Defender Pro Security'

const root = path.join(__dirname, '..')
const electronDir = path.join(root, 'node_modules', 'electron')
const distDir = path.join(electronDir, 'dist')
// The icons live in resources/ (alongside the ones the main process imports),
// not in build/. This used to point only at build/icon.ico, which doesn't
// exist — so the `if (!fs.existsSync(ico)) return` below silently skipped all
// branding and dev kept the stock Electron icon. build/ is still honoured
// first in case a packaging-specific icon is ever added there.
const ico = [path.join(root, 'build', 'icon.ico'), path.join(root, 'resources', 'icon.ico')].find(
  (p) => fs.existsSync(p)
)
const stamp = path.join(distDir, '.branded')

// Task Manager and the taskbar label a process by its executable's *file name*,
// not its version-info metadata, so stamping alone still showed "Electron".
// The electron package launches whatever dist/path.txt points at, so renaming
// the binary and updating that pointer is what actually changes the name.
const pathFile = path.join(electronDir, 'path.txt')
const targetExeName = PRODUCT_NAME + '.exe'
const stockExe = path.join(distDir, 'electron.exe')
const exe = path.join(distDir, targetExeName)

// Bundled with electron-winstaller; this is the same tool electron-builder
// uses to stamp the packaged executable.
const rcedit = path.join(root, 'node_modules', 'electron-winstaller', 'vendor', 'rcedit.exe')

function main() {
  if (process.platform !== 'win32') return
  if (!ico) {
    console.warn('[brand] no icon.ico found - dev window keeps the stock Electron icon')
    return
  }

  // A fresh `npm install` restores dist/electron.exe; fold it back in.
  if (fs.existsSync(stockExe)) {
    fs.rmSync(exe, { force: true })
    fs.renameSync(stockExe, exe)
    fs.rmSync(stamp, { force: true })
  }
  if (!fs.existsSync(exe)) return

  if (fs.readFileSync(pathFile, 'utf8').trim() !== targetExeName) {
    fs.writeFileSync(pathFile, targetExeName)
  }

  // Re-stamp only when the binary has been replaced (e.g. by npm install),
  // so the common case costs nothing.
  const current = String(fs.statSync(exe).mtimeMs)
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === current) return

  if (!fs.existsSync(rcedit)) {
    console.warn('[brand] rcedit not found - dev window keeps the stock Electron icon')
    return
  }

  execFileSync(rcedit, [
    exe,
    '--set-icon',
    ico,
    '--set-version-string',
    'ProductName',
    PRODUCT_NAME,
    '--set-version-string',
    'FileDescription',
    PRODUCT_NAME,
    '--set-version-string',
    'CompanyName',
    COMPANY_NAME,
    '--set-version-string',
    'InternalName',
    PRODUCT_NAME,
    '--set-version-string',
    'OriginalFilename',
    PRODUCT_NAME + '.exe'
  ])

  fs.writeFileSync(stamp, String(fs.statSync(exe).mtimeMs))
  console.log('[brand] dev Electron binary branded as "' + PRODUCT_NAME + '"')
}

try {
  main()
} catch (err) {
  // Never block `npm run dev` over cosmetics (the file is locked while the
  // app is running, for instance).
  console.warn('[brand] skipped:', err.message)
}
