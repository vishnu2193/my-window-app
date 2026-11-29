import { desktopCapturer, screen } from 'electron'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { hideApp, showApp, suspendContentProtectionForCapture } from './windowManager'

// The renderer only ever draws this into a ~46×30 status thumbnail, so
// shipping the full-resolution screenshot to it (~560 KB of base64 per
// capture, held in React state) is pure waste.
const PREVIEW_WIDTH = 240
const PREVIEW_QUALITY = 70

function toPreviewDataUrl(image) {
  const small =
    image.getSize().width > PREVIEW_WIDTH
      ? image.resize({ width: PREVIEW_WIDTH, quality: 'good' })
      : image
  return `data:image/jpeg;base64,${small.toJPEG(PREVIEW_QUALITY).toString('base64')}`
}

// desktopCapturer.getSources() is a native call with no timeout of its own;
// it has been observed to hang indefinitely on some Windows machines (GPU
// driver hiccups, DRM-protected content on screen, etc.). Without a bound
// here, that hang would leave the window hidden forever (showApp() below
// never runs) and captureBusy stuck true forever — i.e. the whole app
// looking permanently frozen/hidden until it's killed and restarted.
const CAPTURE_SOURCES_TIMEOUT_MS = 8000

// Some applications (banking apps, DRM video, and this app's own
// "Invisible to screen share" mode) call SetWindowDisplayAffinity to opt out
// of screen capture. Windows then hands *every* capturer — this one, OBS,
// Teams, Zoom — a black rectangle where that window is. That is the OS
// enforcing the other app's choice and there is no way around it, so the
// only useful thing to do is recognise it and say so, instead of running OCR
// on black pixels and reporting "no text found".
const BLACK_LEVEL = 24 // per-channel value below which a pixel counts as black
export const PROTECTED_BLACK_RATIO = 0.35

// Fraction of the captured frame that is essentially black. Sampled on a
// coarse grid (a few thousand pixels) rather than per-pixel, since a 4K
// screenshot is ~33M of them and this runs on the main process.
export function measureBlackRatio(image) {
  try {
    const { width, height } = image.getSize()
    if (!width || !height) return 0
    const bitmap = image.toBitmap() // BGRA, 4 bytes per pixel
    const stepX = Math.max(1, Math.floor(width / 80))
    const stepY = Math.max(1, Math.floor(height / 50))
    let sampled = 0
    let dark = 0
    for (let y = 0; y < height; y += stepY) {
      for (let x = 0; x < width; x += stepX) {
        const i = (y * width + x) * 4
        sampled++
        if (bitmap[i] < BLACK_LEVEL && bitmap[i + 1] < BLACK_LEVEL && bitmap[i + 2] < BLACK_LEVEL) {
          dark++
        }
      }
    }
    return sampled ? dark / sampled : 0
  } catch (err) {
    console.error('Could not measure the captured frame:', err)
    return 0
  }
}

// Grabs a full-resolution screenshot of the primary display via
// desktopCapturer. Shared by captureScreen() below (which then downsizes it
// to a status-strip preview) and regionCapture.js (which needs the full
// pixels to crop a user-selected region out of) — both want the same
// source-lookup/timeout behavior, so it lives in one place instead of two.
export async function capturePrimaryDisplayImage() {
  const display = screen.getPrimaryDisplay()
  const scaleFactor = display.scaleFactor || 1
  const sources = await Promise.race([
    desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(display.size.width * scaleFactor),
        height: Math.round(display.size.height * scaleFactor)
      }
    }),
    new Promise((_, reject) =>
      setTimeout(
        () => reject(new Error('Timed out waiting for desktopCapturer.getSources()')),
        CAPTURE_SOURCES_TIMEOUT_MS
      )
    )
  ])
  const source = sources.find((s) => s.display_id === String(display.id)) || sources[0]
  if (!source || source.thumbnail.isEmpty()) throw new Error('No screen source available')
  return { image: source.thumbnail, display, scaleFactor }
}

// Right after hideApp()/showApp() toggles window visibility, Windows'
// desktop-duplication (DXGI) hasn't always finished recompositing by the
// time desktopCapturer asks for a frame — it can hand back one stale/solid
// black frame for the *entire* screen, not because anything is genuinely
// capture-protected, just because the compositor wasn't ready yet. That's
// the "sometimes the screenshot is just a full black screen" symptom: a
// one-off timing race, not the SetWindowDisplayAffinity case described
// above. A frame that's almost entirely black is retried a few times
// (each with a short backoff) before it's accepted as real — genuinely
// protected content stays black on every attempt, so this only costs time
// on the rare transient case and never masks real protection.
const BLACK_FRAME_RETRY_ATTEMPTS = 3
const BLACK_FRAME_RETRY_DELAY_MS = 150

export async function capturePrimaryDisplayImageRetrying() {
  let last = null
  for (let attempt = 1; attempt <= BLACK_FRAME_RETRY_ATTEMPTS; attempt++) {
    const result = await capturePrimaryDisplayImage()
    const blackRatio = measureBlackRatio(result.image)
    last = { ...result, blackRatio }
    if (blackRatio <= PROTECTED_BLACK_RATIO || attempt === BLACK_FRAME_RETRY_ATTEMPTS) return last
    console.warn(
      `[capture] attempt ${attempt} came back ${Math.round(blackRatio * 100)}% black — retrying in case it's a transient compositor race`
    )
    await new Promise((r) => setTimeout(r, BLACK_FRAME_RETRY_DELAY_MS))
  }
  return last
}

// Hides the app window, captures the whole screen behind it, restores the
// window, and returns the saved PNG's path plus a small preview for the UI
// (the app itself is never in frame). Returns null if anything failed.
export async function captureScreen() {
  // See the comment on suspendContentProtectionForCapture: the window is
  // about to be genuinely hidden for this capture anyway, so there is
  // nothing for content protection to do here except risk the
  // hide/show-triggers-a-black-rectangle bug — drop it for the duration and
  // put it back once the window is visible again.
  const restoreProtection = suspendContentProtectionForCapture()
  hideApp()
  await new Promise((r) => setTimeout(r, 250))

  let image = null
  let blackRatio = 0
  try {
    ;({ image, blackRatio } = await capturePrimaryDisplayImageRetrying())
  } catch (err) {
    console.error('Screen capture failed:', err)
    return null
  } finally {
    // Restore protection before the window becomes visible again, then show
    // it — the pixels are already in memory by this point, so bring the
    // window back before doing any encoding/disk work — that keeps it
    // hidden for the capture itself and nothing more.
    restoreProtection()
    showApp()
  }

  try {
    const tempFile = path.join(os.tmpdir(), 'screenshot-' + Date.now() + '.png')
    const png = image.toPNG()
    // Async so a multi-megabyte write doesn't block the main process (and
    // with it every window and global shortcut) while it lands on disk.
    await fs.promises.writeFile(tempFile, png)
    console.log('Screenshot saved:', tempFile, png.length, 'bytes')
    if (blackRatio > PROTECTED_BLACK_RATIO) {
      console.warn(
        `[capture] ${Math.round(blackRatio * 100)}% of the frame is black — a capture-protected window is likely on screen`
      )
    }
    return { path: tempFile, preview: toPreviewDataUrl(image), blackRatio }
  } catch (err) {
    console.error('Saving the screenshot failed:', err)
    return null
  }
}
