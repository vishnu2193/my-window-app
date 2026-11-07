import { app, net, nativeImage } from 'electron'
import fs from 'fs'
import path from 'path'

// Alternative to the Google Lens browser automation: instead of driving a
// real browser session through CDP (fragile — Google changes the DOM, blocks
// uploads, redirects to stale sessions), the screenshot is answered with a
// single HTTPS request to a multimodal model, with local OCR as the no-key
// fallback.
//
// Every provider below speaks the OpenAI chat-completions format (Gemini and
// OpenRouter both expose OpenAI-compatible endpoints, and so does Ollama), so
// they all share one request path and differ only in URL / model / auth.

export const PROVIDERS = {
  gemini: {
    label: 'Google Gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    // 3.6-flash is the most reliably available free-tier vision model; the
    // newest models are frequently capacity-limited (HTTP 503).
    defaultModel: 'gemini-3.6-flash',
    fallbackModels: ['gemini-3.5-flash', 'gemini-3.8-flash', 'gemini-flash-latest'],
    envVars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    keyUrl: 'https://aistudio.google.com/apikey',
    free: 'Free tier: ~1,500 requests/day, no credit card required.',
    needsKey: true,
    // Gemini 3.x "thinks" before answering by default. On a full screenshot
    // that costs ~40s and eats the max_tokens budget (answers come back
    // truncated, or empty with finish_reason "length"). Reading a question off
    // the screen needs no deliberation, so turning it off takes a capture from
    // ~40s to ~5s and makes the answer complete.
    extraBody: { reasoning_effort: 'none' }
  },
  openrouter: {
    label: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    // ":free" variants cost nothing, but the catalogue churns — models are
    // retired without notice, so the fallback chain matters here. All of
    // these accept image input; verify against
    // https://openrouter.ai/api/v1/models if a 404 starts showing up.
    defaultModel: 'google/gemma-4-31b-it:free',
    fallbackModels: [
      'google/gemma-4-26b-a4b-it:free',
      'nvidia/nemotron-3.5-super-vl:free',
      'thinkingmachines/inkling:free'
    ],
    envVars: ['OPENROUTER_API_KEY'],
    keyUrl: 'https://openrouter.ai/keys',
    free: 'Free tier: 50 requests/day (1,000/day after $10 lifetime credit).',
    needsKey: true,
    // OpenRouter asks callers to identify themselves; without these it can
    // answer with a 403 challenge page instead of JSON.
    extraHeaders: {
      'HTTP-Referer': 'https://github.com/electron-vite',
      'X-Title': 'Defender Pro'
    }
  },
  ollama: {
    label: 'Ollama (local)',
    url: 'http://127.0.0.1:11434/v1/chat/completions',
    defaultModel: 'llava',
    envVars: [],
    keyUrl: 'https://ollama.com/download',
    free: 'Runs entirely on your machine. No key, no limits. Needs Ollama installed.',
    needsKey: false
  },
  openai: {
    label: 'OpenAI',
    url: 'https://api.openai.com/v1/chat/completions',
    defaultModel: 'gpt-4o-mini',
    envVars: ['OPENAI_API_KEY'],
    keyUrl: 'https://platform.openai.com/api-keys',
    free: 'Paid only — requires billing set up.',
    needsKey: true
  }
}

const DEFAULT_PROVIDER = 'ollama'
// Per-attempt, not per-capture. A real screenshot is a big prompt, so even a
// healthy model can take ~15s; an overloaded one stalls ~50s before answering
// 503. This has to clear the former without making the fallback chain
// unusably slow when every model is struggling.
const REQUEST_TIMEOUT_MS = 60000
// Upper bound on the whole model-fallback walk. A capture is only useful while
// the question is still on screen, so it's better to give up and fall back to
// OCR than to spend minutes stepping through overloaded models.
const TOTAL_BUDGET_MS = 90000

const SYSTEM_PROMPT =
  "You are looking at a screenshot of the user's screen. Identify the question, problem, " +
  'or task shown in it and answer it directly and correctly. ' +
  'Start with the answer itself (for multiple choice, name the correct option first), ' +
  'then give a brief explanation. Be concise — a few sentences at most. ' +
  'If the screenshot contains no answerable question, say so in one line and describe what it shows.'

// Conversational counterpart to SYSTEM_PROMPT, used by AI chat mode. The
// screenshot prompt assumes every message is an image of the user's screen,
// which reads wrong once there's a back-and-forth thread.
const CHAT_SYSTEM_PROMPT =
  'You are a helpful assistant in a chat window. Answer the user directly and correctly. ' +
  'Keep replies concise — a few sentences unless more detail is clearly needed. ' +
  'When the user attaches a screenshot, identify the question or task shown in it and ' +
  'answer that, naming the correct option first for multiple choice. ' +
  'Earlier messages in the conversation are context — use them when the user refers back.'

// alongside the screenshot in AI answer mode; `lens` is the text typed into
// Google's search box in Lens mode, which is searched together with the
// uploaded image. Both fall back to these defaults when cleared.
export const DEFAULT_PROMPTS = {
  ai: 'Answer the question shown in this screenshot.',
  lens: 'answer please'
}

// Reads the saved prompts with defaults filled in. Exported so the Lens flow
// in the main process can use the same stored value.
export function getPrompts() {
  const saved = readSettingsFile().prompts || {}
  const pick = (key) => {
    const value = typeof saved[key] === 'string' ? saved[key].trim() : ''
    return value || DEFAULT_PROMPTS[key]
  }
  return { ai: pick('ai'), lens: pick('lens') }
}

function settingsFile() {
  return path.join(app.getPath('userData'), 'ai-settings.json')
}

// Renaming the app moved userData (Electron derives it from the app name),
// which would otherwise strand an existing API key and custom prompts in the
// old folder and look like the settings had been wiped. Copy them across once.
const LEGACY_APP_DIRS = ['my-windows-app', 'Electron']
let migratedLegacySettings = false

function migrateLegacySettingsFile() {
  if (migratedLegacySettings) return
  migratedLegacySettings = true
  try {
    const target = settingsFile()
    if (fs.existsSync(target)) return
    const parent = path.dirname(app.getPath('userData'))
    for (const dir of LEGACY_APP_DIRS) {
      const source = path.join(parent, dir, 'ai-settings.json')
      if (source === target || !fs.existsSync(source)) continue
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(source, target)
      console.log('Migrated settings from', source)
      return
    }
  } catch (err) {
    // Never block startup over this — worst case the user re-enters a key.
    console.error('Settings migration failed:', err)
  }
}

// electron-vite exposes MAIN_VITE_-prefixed .env values to the main process;
// a plain (unprefixed) variable in the real environment works too.
function envApiKey(providerId) {
  const names = PROVIDERS[providerId]?.envVars || []
  for (const name of names) {
    const value = (
      process.env[name] ||
      process.env[`MAIN_VITE_${name}`] ||
      import.meta.env?.[`MAIN_VITE_${name}`] ||
      ''
    ).trim()
    if (value) return value
  }
  return ''
}

function readSettingsFile() {
  migrateLegacySettingsFile()
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'))
    if (!parsed || typeof parsed !== 'object') return {}
    return migrate(parsed)
  } catch {
    // Missing or corrupt settings file is normal on first run.
    return {}
  }
}

// The first version of this feature was OpenAI-only and stored a flat
// { apiKey, model }. Fold those into the per-provider shape so an existing
// key keeps working instead of being silently ignored.
function migrate(settings) {
  if (!('apiKey' in settings) && !('model' in settings)) return settings
  const next = {
    ...settings,
    keys: { ...(settings.keys || {}) },
    models: { ...(settings.models || {}) }
  }
  if (settings.apiKey && !next.keys.openai) next.keys.openai = settings.apiKey
  if (settings.model && !next.models.openai) next.models.openai = settings.model
  if (!next.provider) next.provider = settings.apiKey ? 'openai' : DEFAULT_PROVIDER
  delete next.apiKey
  delete next.model
  return next
}

// Resolved config actually used for a request: a key saved in the app UI wins
// over the environment, so a user can override a baked-in .env value.
function resolveConfig(overrideProvider) {
  const saved = readSettingsFile()
  const providerId =
    overrideProvider && PROVIDERS[overrideProvider]
      ? overrideProvider
      : PROVIDERS[saved.provider]
        ? saved.provider
        : DEFAULT_PROVIDER
  const provider = PROVIDERS[providerId]

  const savedKey = (saved.keys?.[providerId] || '').trim()
  const fromEnv = envApiKey(providerId)
  const apiKey = savedKey || fromEnv

  return {
    providerId,
    provider,
    apiKey,
    // Local providers need no credentials, so treat them as always ready.
    ready: provider.needsKey ? Boolean(apiKey) : true,
    keySource: savedKey ? 'settings' : fromEnv ? 'env' : 'none',
    model: (saved.models?.[providerId] || '').trim() || provider.defaultModel
  }
}

// Never hand raw keys back to the renderer — only enough to show which key
// is in use.
export function getPublicSettings() {
  const { providerId, apiKey, ready, keySource, model } = resolveConfig()
  return {
    provider: providerId,
    providers: Object.entries(PROVIDERS).map(([id, p]) => ({
      id,
      label: p.label,
      free: p.free,
      keyUrl: p.keyUrl,
      needsKey: p.needsKey,
      defaultModel: p.defaultModel
    })),
    ready,
    needsKey: PROVIDERS[providerId].needsKey,
    keySource,
    model,
    prompts: getPrompts(),
    promptDefaults: { ...DEFAULT_PROMPTS },
    maskedKey: apiKey ? apiKey.slice(0, 6) + '…' + apiKey.slice(-4) : ''
  }
}

export function saveSettings({ provider, apiKey, model, prompts } = {}) {
  const current = readSettingsFile()
  const next = {
    ...current,
    keys: { ...(current.keys || {}) },
    models: { ...(current.models || {}) }
  }

  if (provider && PROVIDERS[provider]) next.provider = provider
  // Edits always apply to the provider being configured, which may differ
  // from the one currently selected.
  const target = provider && PROVIDERS[provider] ? provider : resolveConfig().providerId

  if (apiKey !== undefined) {
    const trimmed = String(apiKey).trim()
    if (trimmed) next.keys[target] = trimmed
    else delete next.keys[target] // empty input clears the override, falling back to env
  }
  if (model !== undefined) {
    const trimmed = String(model).trim()
    if (trimmed && trimmed !== PROVIDERS[target].defaultModel) next.models[target] = trimmed
    else delete next.models[target]
  }

  // Prompts are app-wide rather than per-provider. An empty field clears the
  // override so the built-in default is used again.
  if (prompts && typeof prompts === 'object') {
    next.prompts = { ...(current.prompts || {}) }
    for (const key of Object.keys(DEFAULT_PROMPTS)) {
      if (prompts[key] === undefined) continue
      const trimmed = String(prompts[key]).trim()
      if (trimmed && trimmed !== DEFAULT_PROMPTS[key]) next.prompts[key] = trimmed
      else delete next.prompts[key]
    }
  }

  fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2), { mode: 0o600 })
  return getPublicSettings()
}

// --- Local OCR (no API key, no network after the first language download) ---

let ocrWorkerPromise = null

async function getOcrWorker() {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = (async () => {
      const { createWorker } = await import('tesseract.js')
      // Keep the downloaded language data next to the app's own data so it
      // is fetched once, not on every run. tesseract.js silently skips
      // caching if this directory doesn't already exist, so create it first.
      const cachePath = path.join(app.getPath('userData'), 'tessdata')
      await fs.promises.mkdir(cachePath, { recursive: true })
      return createWorker('eng', 1, { cachePath })
    })().catch((err) => {
      ocrWorkerPromise = null // let the next attempt retry instead of caching the failure
      throw err
    })
  }
  return ocrWorkerPromise
}

export async function extractText(imagePath) {
  const worker = await getOcrWorker()
  const { data } = await worker.recognize(imagePath)
  return (data?.text || '').replace(/[ \t]+\n/g, '\n').trim()
}

export async function terminateOcr() {
  if (!ocrWorkerPromise) return
  const pending = ocrWorkerPromise
  ocrWorkerPromise = null
  try {
    const worker = await pending
    await worker.terminate()
  } catch {
    // Nothing to clean up if the worker never started successfully.
  }
}

// --- Chat completion (shared by every provider) ---

// Transient conditions worth retrying or failing over to another model:
// 503 = model overloaded, 429 = rate limited, 500/502 = upstream hiccup,
// 404 = this model isn't served on this endpoint for this key.
const TRANSIENT_STATUS = new Set([404, 408, 429, 500, 502, 503])

class ApiError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
    this.transient = TRANSIENT_STATUS.has(status)
  }
}

async function singleAttempt({
  provider,
  apiKey,
  model,
  content,
  history = [],
  systemPrompt = SYSTEM_PROMPT,
  timeoutMs = REQUEST_TIMEOUT_MS
}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const headers = { 'Content-Type': 'application/json', ...(provider.extraHeaders || {}) }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`

    // net.fetch (Chromium's stack) rather than global fetch (Node/undici):
    // it honours the system proxy and the OS certificate store, so corporate
    // networks that TLS-intercept traffic don't fail with
    // SELF_SIGNED_CERT_IN_CHAIN the way plain fetch does.
    const response = await net.fetch(provider.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        max_tokens: 700,
        ...(provider.extraBody || {}),
        messages: [{ role: 'system', content: systemPrompt }, ...history, { role: 'user', content }]
      }),
      signal: controller.signal
    })

    const raw = await response.text()
    let body = null
    try {
      body = JSON.parse(raw)
    } catch {
      // Some gateways return HTML or plain text on error — keep `raw` for the message.
    }
    // Gemini wraps its error payload in a single-element array, so the usual
    // `body.error` lookup misses it and the real reason gets truncated away.
    const errorBody = (Array.isArray(body) ? body[0]?.error : body?.error) || null

    if (!response.ok) {
      const detail = errorBody?.message || raw.slice(0, 300) || `HTTP ${response.status}`
      throw new ApiError(
        `${provider.label} request failed (${response.status}): ${detail}`,
        response.status
      )
    }
    // OpenRouter reports upstream failures in a 200 response body.
    if (errorBody) throw new Error(`${provider.label} error: ${errorBody.message || 'unknown'}`)

    const choice = body?.choices?.[0]
    const answer = choice?.message?.content?.trim()
    if (!answer) {
      // A reasoning model can spend its whole token budget thinking and return
      // nothing; say so rather than the generic "empty answer".
      if (choice?.finish_reason === 'length') {
        throw new Error(
          `${provider.label} (${model}) used its entire token budget before answering.`
        )
      }
      throw new Error(`${provider.label} returned an empty answer`)
    }
    return answer
  } catch (err) {
    // A stalled model should hand over to the next candidate, not kill the
    // whole capture — treat a timeout as transient (408).
    if (err.name === 'AbortError') {
      throw new ApiError(`${provider.label} request timed out (${model})`, 408)
    }
    // Connection failures surface as an opaque "fetch failed" otherwise.
    const cause = err.cause?.code || ''
    if (cause === 'ECONNREFUSED' || /ERR_CONNECTION_REFUSED/.test(err.message)) {
      throw new Error(`Could not reach ${provider.label} at ${provider.url} — is it running?`)
    }
    if (/CERT|SELF_SIGNED/i.test(cause + err.message)) {
      throw new Error(
        `TLS error reaching ${provider.label}. If you're on a corporate network that inspects ` +
          `traffic, the proxy's certificate must be trusted by Windows. (${err.message})`
      )
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

// The provider's own 429 body is a wall of JSON; this is what the user can
// actually act on. Gemini reports the per-model daily cap and how long until
// it resets, so pull those out when they're there.
function quotaError(provider, chain, err) {
  const limit = /limit:\s*(\d+)/.exec(err.message)?.[1]
  const retry = /retry in ([\dhms.]+)/
    .exec(err.message)?.[1]
    // The capture swallows the sentence's full stop, and the provider reports
    // nanosecond precision ("17h37m42.013917909s") — neither is useful here.
    .replace(/[^\dhms]+$/, '')
    .replace(/\.\d+(?=s$)/, '')
  return new Error(
    `${provider.label} daily free-tier quota is used up on all ${chain.length} models` +
      (limit ? ` (${limit} requests/day each)` : '') +
      (retry ? `. Resets in about ${retry}` : '') +
      '. Switch provider in Settings, or use a key with billing enabled.'
  )
}

// Free-tier models are frequently overloaded (HTTP 503) or unavailable on a
// given key (404). Rather than failing the whole capture, walk the preferred
// model then its fallbacks, retrying each once, and report which one answered.
//
// The walk is bounded by TOTAL_BUDGET_MS as well as by the per-attempt
// timeout: without an overall deadline, every candidate stalling for the full
// REQUEST_TIMEOUT_MS would leave a capture spinning for minutes. Giving up
// early lets answerFromScreenshot fall back to OCR while the user is still
// looking at the screen they captured.
async function chatCompletion({
  provider,
  apiKey,
  model,
  content,
  history = [],
  systemPrompt = SYSTEM_PROMPT,
  onProgress = () => {}
}) {
  const chain = [model, ...(provider.fallbackModels || []).filter((m) => m !== model)]
  const deadline = Date.now() + TOTAL_BUDGET_MS
  const remaining = () => deadline - Date.now()
  let lastError = null

  for (let i = 0; i < chain.length; i++) {
    const candidate = chain[i]
    for (let attempt = 0; attempt < 2; attempt++) {
      if (remaining() <= 0) {
        throw new Error(
          `${provider.label} did not answer within ${Math.round(TOTAL_BUDGET_MS / 1000)}s ` +
            `(tried ${chain.slice(0, i + 1).join(', ')}). ` +
            `Last error: ${lastError?.message || 'timed out'}`
        )
      }
      try {
        const answer = await singleAttempt({
          provider,
          apiKey,
          model: candidate,
          content,
          history,
          systemPrompt,
          timeoutMs: Math.min(REQUEST_TIMEOUT_MS, remaining())
        })
        return { answer, model: candidate, fellBack: candidate !== model }
      } catch (err) {
        lastError = err
        // A hard error (bad key, bad request) won't improve by retrying or by
        // switching models, so surface it immediately.
        if (!(err instanceof ApiError) || !err.transient) throw err
        // Retry the same model once for genuinely momentary failures. A 404
        // ("not served on this endpoint") and a 429 (daily quota, which Gemini
        // charges per model and resets in hours) won't clear on a retry — but
        // the next model in the chain has its own quota, so move straight on.
        // A rejected model answers in ~400ms, making the walk cheap.
        if (attempt === 0 && err.status !== 404 && err.status !== 429) {
          onProgress(`${candidate} is busy — retrying…`)
          await new Promise((r) => setTimeout(r, 1200))
          continue
        }
        break
      }
    }
    const next = chain[i + 1]
    if (next) onProgress(`${candidate} unavailable — trying ${next}…`)
  }

  // Every model refusing on quota is a distinct, actionable situation — don't
  // bury it under a generic "unavailable".
  if (lastError?.status === 429) {
    const quota = quotaError(provider, chain, lastError)
    quota.status = 429
    throw quota
  }
  throw new Error(
    `All ${provider.label} models were unavailable (tried ${chain.join(', ')}). ` +
      `Last error: ${lastError?.message || 'unknown'}`
  )
}

// A full-resolution screenshot PNG is ~700 KB, which base64-encodes to ~900 KB
// of request body. Models downsample large images anyway, so a width-capped
// JPEG carries the same readable text in roughly a third of the bytes.
const MAX_IMAGE_WIDTH = 1600
const JPEG_QUALITY = 80

function toCompactDataUrl(imagePath) {
  let image = nativeImage.createFromPath(imagePath)
  if (image.isEmpty()) throw new Error('Could not read the screenshot for the vision request')
  if (image.getSize().width > MAX_IMAGE_WIDTH) {
    image = image.resize({ width: MAX_IMAGE_WIDTH, quality: 'good' })
  }
  return `data:image/jpeg;base64,${image.toJPEG(JPEG_QUALITY).toString('base64')}`
}

function askWithImage({ provider, apiKey, model, imagePath, onProgress }) {
  return chatCompletion({
    provider,
    apiKey,
    model,
    onProgress,
    content: [
      { type: 'text', text: getPrompts().ai },
      { type: 'image_url', image_url: { url: toCompactDataUrl(imagePath) } }
    ]
  })
}

function askWithText({ provider, apiKey, model, text, onProgress }) {
  return chatCompletion({
    provider,
    apiKey,
    model,
    onProgress,
    content: `This text was extracted from a screenshot by OCR, so it may contain small errors:\n\n${text}\n\n${getPrompts().ai}`
  })
}

// Cheap round-trip so the user can confirm a key/model/endpoint works from
// Settings, instead of finding out on their next capture.
export async function testConnection() {
  const { provider, apiKey, model, ready } = resolveConfig()
  if (!ready) return { ok: false, error: `${provider.label} needs an API key.` }
  try {
    const result = await chatCompletion({
      provider,
      apiKey,
      model,
      content: 'Reply with the single word: ok'
    })
    return {
      ok: true,
      message: result.fellBack
        ? `${provider.label} is working, but ${model} was unavailable — used ${result.model} instead.`
        : `${provider.label} / ${result.model} is working.`
    }
  } catch (error) {
    return { ok: false, error: error.message }
  }
}

/**
 * Answers whatever question is visible in a screenshot.
 *
 * Order of preference:
 *  1. vision — send the image straight to the model (most accurate)
 *  2. ocr+llm — if the image call fails, retry with OCR'd text
 *  3. ocr — provider not configured: return the extracted question text so
 *     the capture is still useful
 */
export async function answerFromScreenshot({ imagePath, onProgress = () => {} }) {
  const { provider, apiKey, model, ready } = resolveConfig()

  if (!ready) {
    onProgress('Reading screen text (OCR)…')
    const text = await extractText(imagePath)
    return {
      source: 'ocr',
      model: null,
      ocrText: text,
      answer: null,
      needsKey: true,
      note: text
        ? `No ${provider.label} API key set — showing the text read from your screen. Add a key in Settings to get an answer.`
        : `No ${provider.label} API key set, and no readable text was found in the screenshot.`
    }
  }

  try {
    onProgress(`Asking ${model}…`)
    const result = await askWithImage({ provider, apiKey, model, imagePath, onProgress })
    return {
      source: 'vision',
      model: result.model,
      answer: result.answer,
      ocrText: null,
      needsKey: false,
      note: result.fellBack ? `${model} was unavailable — answered with ${result.model}.` : null
    }
  } catch (visionError) {
    console.error('[ai] vision call failed, falling back to OCR:', visionError)
    onProgress('Vision call failed — retrying with OCR…')
    const text = await extractText(imagePath)
    if (!text) throw visionError // nothing to retry with; surface the original failure

    // A quota/auth failure will hit the text request too, so don't waste the
    // time — but the OCR text alone is still worth showing.
    if (visionError.status !== 429) {
      try {
        const result = await askWithText({ provider, apiKey, model, text, onProgress })
        return {
          source: 'ocr+llm',
          model: result.model,
          answer: result.answer,
          ocrText: text,
          needsKey: false,
          note: `Image request failed (${visionError.message}) — answered from OCR text instead.`
        }
      } catch (textError) {
        console.error('[ai] OCR text call failed too:', textError)
      }
    }

    // Both model routes are unavailable. Returning the screen text keeps the
    // capture useful instead of handing back a bare error.
    return {
      source: 'ocr',
      model: null,
      ocrText: text,
      answer: null,
      needsKey: false,
      note: `${provider.label} could not answer (${visionError.message}) — showing the text read from your screen.`
    }
  }
}

// Only the last few turns are replayed: a long thread of screenshot answers
// would blow past the token budget (and the per-request max_tokens) long
// before it stopped being useful as context.
const MAX_HISTORY_TURNS = 10

/**
 * Answers a typed message in AI chat mode, with the conversation so far as
 * context. Unlike answerFromScreenshot there's no OCR fallback — a typed
 * question has no image to read — so a missing key is reported directly.
 *
 * @param {object}   params
 * @param {string}   params.text     The user's new message.
 * @param {Array}    params.history  Prior turns as `{ role, content }` pairs.
 * @param {Function} params.onProgress
 */
export async function answerFromChat({ text, history = [], onProgress = () => {} }) {
  const question = String(text || '').trim()
  if (!question) return { error: 'Nothing to ask' }

  const { provider, apiKey, model, ready } = resolveConfig()
  if (!ready) {
    return {
      needsKey: true,
      error: `No ${provider.label} API key set — add one in Settings to chat.`
    }
  }

  // Images are dropped from replayed turns: re-sending every past screenshot
  // on each message multiplies the request size with little added context.
  const trimmed = history
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && m.content)
    .slice(-MAX_HISTORY_TURNS)
    .map((m) => ({ role: m.role, content: String(m.content) }))

  try {
    onProgress(`Asking ${model}…`)
    const result = await chatCompletion({
      provider,
      apiKey,
      model,
      content: question,
      history: trimmed,
      systemPrompt: CHAT_SYSTEM_PROMPT,
      onProgress
    })
    return {
      source: 'chat',
      model: result.model,
      answer: result.answer,
      needsKey: false,
      note: result.fellBack ? `${model} was unavailable — answered with ${result.model}.` : null
    }
  } catch (error) {
    console.error('[ai] chat call failed:', error)
    return { error: error.message }
  }
}
