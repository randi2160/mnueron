# Browser extension architecture

One copy of the code in `extension/`. Chrome and Edge get the same files: today the two
packages are identical byte for byte.

```
extension/                       scripts/extension.mjs
  manifest.json    ─────────────▶  follow every file the manifest leads to
  background.js                    check for what a store refuses
  popup, options                   write dist-extension/<browser>/ and a zip
  scrapers/        one per site
  lib/platform.js  everything about the browser
  lib/suggestions_overlay.js
```

## Parts

| Part | Does | May |
| --- | --- | --- |
| `background.js` | All requests to Mnueron, saving, importing | Hold the token |
| `popup`, `options` | The user's buttons and settings | Ask the background for anything |
| `scrapers/*`, `suggestions_overlay.js` | Run on claude.ai, chatgpt.com and gemini.google.com | Ask for seven things, listed in `platform.js`. Never see the token or change a setting |

Saving is a click, a shortcut, or automatic if the user switched that on. Each save
sends only what is new in that chat.

## Where browsers differ

`lib/platform.js` and `TARGETS` in `scripts/extension.mjs`. Nothing else may test for a
browser. At the moment the differences are: Edge refuses `update_url` and a name or
description that mentions Chrome. Both are checked when building.

No polyfill is used. Chrome and Edge have the same `chrome.*` calls with promises, and a
polyfill would be a dependency that does nothing here.

The token is pasted in, so there is no sign-in redirect to set up per browser.
`lib/auth.js` holds an unused sign-in flow; it isn't in the packages. To use it, add the
`identity` permission and allow `https://<extension id>.chromiumapp.org/` on the server
for each store, because the id differs between the Chrome and the Edge store.

## Other browsers

| Browser | State |
| --- | --- |
| Chrome | Tested in a real browser on every change |
| Edge | Built from the same files. The test runs on GitHub's Windows machines; not supported until it has passed there |
| Brave, Opera, Vivaldi | Not tested. They take the Chrome package |
| Firefox | Planned. `manifest.firefox.json` is from an older version and names files that don't exist. Needs: background as a script instead of a service worker, and a test |
| Safari | Planned. Needs Xcode and an Apple developer account |

To add one: an entry in `TARGETS`, a place to find it in `tests/extension/browser.mjs`, a
CI machine that has it, and a passing run. Only then say it is supported.

## Known limits

- **Gemini chats can't be saved.** Searching memory there works the same way as on the other sites but hasn't been tested on the live site.
- **claude.ai and chatgpt.com are read through the requests their own pages make**, with the page as a fallback. These aren't public APIs and can change any day. Read only your own chats, and check each site's terms.
- **A self-hosted server on your own domain isn't reachable yet**: the extension may only contact mnueron.com and this computer. It needs an optional permission that asks the user for that one address.
- "Show notification when capture is complete" in Options doesn't do anything yet.
- Microsoft Copilot isn't supported in the extension. Copilot can read Mnueron through MCP.
