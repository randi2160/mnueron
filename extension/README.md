# mnueron browser extension

Saves your Claude and ChatGPT conversations to your own mnueron memory. Google
Chrome and Microsoft Edge use the same files; see
[how it is built](../docs/sdk/BROWSER_EXTENSION_ARCHITECTURE.md).

## What it does

- Detects when you're on `claude.ai` or `chatgpt.com`. On `gemini.google.com` you can search your memory, but not save
- One-click "Capture chat" button in the toolbar popup
- Sends the captured transcript to your local mnueron backend (or hosted, if configured)
- Each capture becomes one memory in your namespace of choice — searchable from
  the dashboard, the CLI, and any MCP-connected AI tool

## Requirements

- Chrome (or any Chromium-based browser: Edge, Brave, Arc)
- mnueron running locally with the dashboard server up:
  ```bash
  node dist/cli.js dashboard
  ```
  (or `mnueron dashboard` if installed globally)

## Install (unpacked, dev mode)

This extension isn't published to the Chrome Web Store yet. To use it now:

1. Open `chrome://extensions`, or `edge://extensions` in Edge
2. Toggle **Developer mode** on (top-right)
3. Click **Load unpacked**
4. Pick the `extension/` folder inside this repo
5. The mnueron icon should appear in the toolbar. (Pin it via the puzzle-piece menu for easy access.)
6. On first install, the **Options** page opens automatically. The defaults assume
   `http://localhost:3122` (the mnueron dashboard) — change only if you've
   moved the backend or you want hosted mode.

## How to use

1. Make sure `mnueron dashboard` is running locally — the popup shows "connected"
   when it can reach the backend.
2. Have a conversation on Claude or ChatGPT.
3. When you want to save it, click the mnueron icon in the toolbar and click
   **Capture chat**.
4. A toast confirms how many messages were captured and which namespace
   they landed in. Open the dashboard to see it.

By default captures land in `web-claude` or `web-chatgpt` namespaces. Change
the prefix in **Settings**.

## Auto-capture

Off by default. Turn it on in Options and a chat is saved as it grows: two seconds
after the page stops changing, only the new messages. Temporary chats are left
alone.

## Shortcuts

Alt+Shift+M opens mnueron, Alt+Shift+S saves the chat. Change them under Options >
Shortcuts.

## Build and test

```bash
npm run build:all         # dist-extension/chrome and dist-extension/edge
npm run package:edge      # a zip for the store; package:chrome for the other
npm run test:extensions   # needs "npm run build" first; uses the Chrome and Edge it finds
```

## Hosted backend

If you have the hosted mnueron backend running (see `server/`), set:

- **Hosted URL** → e.g. `https://api.your-mnueron.com`
- **Bearer token** → your `mnu_…` API token
- Check **Use hosted backend instead of local**

The extension is otherwise identical between modes.

## Troubleshooting

### "No scraper loaded on this page"
Reload the chat tab — the content script loads on `document_idle` and may
have missed a fresh navigation. If reloading doesn't fix it, check
`chrome://extensions` → click "Errors" on the mnueron card.

### "No messages found"
The site's DOM has likely changed. Open DevTools console on the chat page —
the scraper logs which selector strategies it tried (e.g. `[mnueron/claude]`).
PRs to add new selectors are welcome; the file to edit is
`extension/scrapers/<site>.js`.

### "Cannot reach backend"
Either `mnueron dashboard` isn't running, or you've moved it to a different
port. Check the URL in Options. The default is `http://localhost:3122`.

### Gemini "not yet implemented"
Correct — see `scrapers/gemini.js`. Gemini's heavily-shadowed DOM needs its
own implementation pass. Coming in a future version.

## File layout

```
extension/
├── manifest.json         MV3 manifest, host permissions, content script registration
├── background.js         service worker (HTTP to mnueron, message routing)
├── lib/platform.js       where settings are kept, and what web pages may ask for
├── popup.html / popup.js toolbar UI
├── options.html / options.js settings page
└── scrapers/
    ├── claude.js         claude.ai DOM scraper
    ├── chatgpt.js        chatgpt.com / chat.openai.com DOM scraper
    └── gemini.js         placeholder (returns 0 messages)
```

## Privacy

- Captured chats never leave your machine unless **Use hosted backend** is
  checked. Local mode talks to `localhost` only.
- Your token is kept on this computer only. Other settings are in the browser's
  sync storage, so they follow your browser profile. Versions before 0.3.0 synced
  the token too; 0.3.0 moves it, and other computers then ask for it once.

## License

Same as the parent project: MIT.
