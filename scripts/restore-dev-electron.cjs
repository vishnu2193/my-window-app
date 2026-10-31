// Counterpart to brand-dev-electron.cjs.
//
// That script renames node_modules/electron/dist/electron.exe to
// "<ProductName>.exe" so dev builds show the right name in the taskbar and
// Task Manager. electron-builder packages from that same directory and expects
// the stock `electron.exe`, so packaging fails with ENOENT unless the original
// name is put back first. This runs before every electron-builder invocation.
const fs = require('fs')
const path = require('path')

const PRODUCT_NAME = 'Defender Pro'

const root = path.join(__dirname, '..')
const electronDir = path.join(root, 'node_modules', 'electron')
const distDir = path.join(electronDir, 'dist')
const pathFile = path.join(electronDir, 'path.txt')
const stamp = path.join(distDir, '.branded')
const stockExe = path.join(distDir, 'electron.exe')
const brandedExe = path.join(distDir, PRODUCT_NAME + '.exe')

function main() {
  if (process.platform !== 'win32') return

  if (fs.existsSync(brandedExe) && !fs.existsSync(stockExe)) {
    fs.renameSync(brandedExe, stockExe)
    // The binary keeps the dev icon/version strings; electron-builder
    // re-stamps the packaged copy, so only the file name matters here.
    fs.rmSync(stamp, { force: true })
    console.log('[brand] restored node_modules/electron/dist/electron.exe for packaging')
  } else {
    fs.rmSync(brandedExe, { force: true })
  }

  if (fs.existsSync(pathFile) && fs.readFileSync(pathFile, 'utf8').trim() !== 'electron.exe') {
    fs.writeFileSync(pathFile, 'electron.exe')
  }
}

main()
