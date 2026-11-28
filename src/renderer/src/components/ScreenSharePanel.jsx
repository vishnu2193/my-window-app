import { memo, useEffect, useRef, useState } from 'react'

// Static view-switcher tabs — hoisted so this array (and its two label
// objects) isn't rebuilt on every render.
const VIEW_TABS = [
  { id: 'live', label: '🖥️ Live screen' },
  { id: 'results', label: '🔎 Results' }
]

// Screen share mode's stage: a live mirror of the primary screen plus the
// Google results for whatever the last scan read off it. Both stay mounted —
// hiding the video with CSS instead of unmounting keeps the capture stream
// alive, so switching back to Live is instant and doesn't re-prompt.
// Memoized: isCapturing stays true for a whole read-and-search run while
// App re-renders on each progress message elsewhere, so this panel — which
// runs its own black-frame-detection timer regardless — has nothing new to
// paint in between.
/* eslint-disable react/prop-types -- no prop-types dependency in this small app */
export const ScreenSharePanel = memo(function ScreenSharePanel({
  resultUrl,
  resultQuery,
  view,
  onViewChange,
  isCapturing
}) {
  const videoRef = useRef(null)
  const [streamError, setStreamError] = useState(null)
  // True while a big part of the live frame is black, which on Windows means
  // a capture-protected window (banking app, DRM video) is on screen.
  const [frameBlocked, setFrameBlocked] = useState(false)
  // Scratch canvas for the black-frame sampler below — created once and
  // reused for the component's whole lifetime instead of being rebuilt every
  // time `view` flips back to 'live' (switching to Results and back is
  // common mid-session, and there's no reason to throw this tiny canvas away
  // each time).
  const sampleCanvasRef = useRef(null)
  if (!sampleCanvasRef.current) {
    const canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 36
    sampleCanvasRef.current = { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) }
  }
  useEffect(() => {
    let cancelled = false
    let stream = null
    navigator.mediaDevices
      // Capped frame rate: this is a readable mirror, not a video player, and
      // a full-resolution 60fps desktop stream is pure CPU burn.
      .getDisplayMedia({ video: { frameRate: 15 }, audio: false })
      .then((captured) => {
        // The effect can be torn down before the permission resolves; a
        // stream left running keeps capturing the desktop forever.
        if (cancelled) {
          captured.getTracks().forEach((track) => track.stop())
          return
        }
        stream = captured
        if (videoRef.current) videoRef.current.srcObject = captured
      })
      .catch((error) => {
        if (!cancelled) setStreamError(error.message)
      })
    return () => {
      cancelled = true
      if (stream) stream.getTracks().forEach((track) => track.stop())
    }
  }, [])
  // Watches the live frame for the black rectangle Windows substitutes for a
  // capture-protected window, so the UI can explain it instead of leaving the
  // user staring at a dark gap. Sampled into a tiny 64x36 canvas every two
  // seconds — far too little work to matter, unlike reading full frames.
  useEffect(() => {
    if (view !== 'live') return
    const { canvas, ctx } = sampleCanvasRef.current
    const check = () => {
      const video = videoRef.current
      if (!video || !video.videoWidth) return
      try {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
        let dark = 0
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] < 24 && data[i + 1] < 24 && data[i + 2] < 24) dark++
        }
        setFrameBlocked(dark / (data.length / 4) > 0.35)
      } catch {
        // A frame that isn't decodable yet just means "check again later".
      }
    }
    const timer = setInterval(check, 2000)
    check()
    return () => clearInterval(timer)
  }, [view])
  return (
    <div className="screenshare">
      <div className="screenshare__bar">
        <div className="pill">
          {VIEW_TABS.map((tab) => (
            <button
              key={tab.id}
              onClick={() => onViewChange(tab.id)}
              disabled={tab.id === 'results' && !resultUrl}
              className={`seg${view === tab.id ? ' seg--active' : ''}`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <span className="screenshare__query">
          {isCapturing
            ? 'Reading the screen…'
            : resultQuery
              ? `Searched: ${resultQuery}`
              : 'Press Scan to read this screen and search Google for it.'}
        </span>
      </div>
      <div className="screenshare__stage">
        {streamError && (
          <div className="screenshare__error">Live view unavailable: {streamError}</div>
        )}
        {!streamError && frameBlocked && view === 'live' && (
          <div className="screenshare__notice">
            🔒 Part of this screen is blank because the app showing it blocks screen capture.
            Windows does this for banking and DRM-protected apps, so every capture tool (Teams,
            Zoom, OBS) sees the same black area — it can&apos;t be read or searched.
          </div>
        )}
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className={`screenshare__video${view === 'live' ? '' : ' is-hidden'}`}
        />
        {resultUrl && (
          // Keyed on the URL so each new search remounts a clean view rather
          // than relying on the <webview> picking up a changed src attribute.
          <webview
            key={resultUrl}
            // eslint-disable-next-line react/no-unknown-property -- Electron-specific <webview> attribute
            partition="screen-search"
            src={resultUrl}
            className={`webview${view === 'results' ? '' : ' is-hidden'}`}
          />
        )}
      </div>
    </div>
  )
})
