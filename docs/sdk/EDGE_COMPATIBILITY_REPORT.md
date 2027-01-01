# Microsoft Edge compatibility

2027-01-01, extension 0.3.0

**Result: the Chrome extension needs no changes to its code for Edge. The package is
built. It has not been run in Edge itself yet**, because Edge couldn't be installed where
this was made. The same test that passed in Chrome 159 runs in Edge on GitHub's Windows
machines (`.github/workflows/extension.yml`) or on any PC that has Edge:

```powershell
npm ci; npm run build; node tests/extension/browser.mjs edge
```

Don't call Edge supported until that has passed.

## What was checked

| | Result |
| --- | --- |
| Files that can be reused as they are | 18 of 18 |
| Extension APIs used | `storage`, `tabs`, `runtime`, `action`, `commands`. Microsoft says the APIs and manifest keys that Chrome supports are [code-compatible](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/developer-guide/port-chrome-extension) with Edge |
| `identity.getAuthToken`, which Edge doesn't have | Not used |
| `update_url` and "Chrome" in the name or description | Not there. The build stops if they come back |
| Manifest V3, no code from the internet, no `eval` | Yes. The build stops otherwise |
| Permissions | `storage`, `activeTab`, `tabs`. Nothing new |
| Sign-in | Token pasted by the user. No redirect address per browser |

## The test, in Chrome 159

Loads the package, starts the worker, connects to a real local Mnueron with an empty
database, clicks Save on a made-up chat, saves again and sends only the new messages,
finds it in search, puts it in the prompt box, and checks that the token isn't in synced
storage. 10 of 10 steps passed.

## Parity with Chrome

Same files, so the same features: saving, automatic saving, importing claude.ai history,
search, putting a memory in the prompt, suggestions with runbooks, hosted and local.

In neither browser: saving from Gemini, Microsoft Copilot, picking a project or workspace
per save, saving prompts or image recipes, a Context Builder, cost figures, a self-hosted
server on your own domain. The list in `BROWSER_EXTENSION_ARCHITECTURE.md` says what each
would need.
