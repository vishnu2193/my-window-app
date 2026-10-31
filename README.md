# my-windows-app

An Electron application with React

## Capture modes

Press **Ctrl+Alt+S** (or the 📸 button) to capture the screen. The 🤖 / 🔍 toolbar
button switches what happens next:

- **🤖 AI answer** (default) — the screenshot is sent in a single HTTPS request to
  a vision model, which reads the question on screen and answers it.
  No browser automation, no DOM scraping. Works with free providers (see below).
- **🔍 Google Lens** — the original flow: uploads the screenshot to Google Images
  through a real browser session and shows the results page.

### Choosing a provider

AI answer mode works with any of these — pick one in **Settings → AI answer**.
All of them speak the same OpenAI-compatible API, so only the key and model differ.

| Provider                    | Free?                                | Notes                                                                                           |
| --------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| **Google Gemini** (default) | ✅ no credit card required           | Best free option. Get a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey) |
| **OpenRouter**              | ✅ 50 requests/day on `:free` models | Key at [openrouter.ai/keys](https://openrouter.ai/keys). Blocked on some corporate networks     |
| **Ollama**                  | ✅ unlimited, fully local            | No key at all. Install [Ollama](https://ollama.com/download), then `ollama pull llava`          |
| **OpenAI**                  | ❌ paid only                         | Requires billing                                                                                |

Paste the key into **Settings → AI answer** (stored in the app's user-data folder),
or set the provider's environment variable — `GEMINI_API_KEY`, `OPENROUTER_API_KEY`,
or `OPENAI_API_KEY` — optionally `MAIN_VITE_`-prefixed in a `.env` file at the project
root. A key saved in the app takes precedence; clearing that field falls back to the
environment variable. Keys are stored per provider, so you can switch without
re-entering them.

Use the **Test** button to confirm the key, model, and network path work before
relying on a capture.

**Without a key**, captures fall back to local OCR (Tesseract) and show the text
read from the screen instead of an answer. The English language data is downloaded
once and cached, so OCR works offline afterwards.

**If the provider is unavailable** — an overloaded model, or a free-tier quota
that's been used up (HTTP 429) — the capture falls back to OCR and shows the screen
text with an explanation, rather than failing outright. An individual capture gives
up after 90 seconds so it can never hang.

**Gemini free-tier capacity is per model, per day.** The Gemini 3.x Flash models
currently allow only **20 requests/day each**, so the app tries `gemini-3.6-flash`
first and falls back through `gemini-3.5-flash`, `gemini-3.8-flash` and
`gemini-flash-latest` — roughly 80 captures a day in total. When all of them are
exhausted the error says how long until the quota resets. Check your own limits at
[ai.dev/rate-limit](https://ai.dev/rate-limit); they vary by model and account.

## Recommended IDE Setup

- [VSCode](https://code.visualstudio.com/) + [ESLint](https://marketplace.visualstudio.com/items?itemName=dbaeumer.vscode-eslint) + [Prettier](https://marketplace.visualstudio.com/items?itemName=esbenp.prettier-vscode)

## Project Setup

### Install

```bash
$ npm install
```

### Development

```bash
$ npm run dev
```

### Build

```bash
# For windows
$ npm run build:win

# For macOS
$ npm run build:mac

# For Linux
$ npm run build:linux
```
