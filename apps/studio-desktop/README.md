# Mnueron Studio desktop

Mnueron Studio as an app for Windows, macOS and Linux: the same account,
allowance and saved chats as mnueron.com and the VS Code extension.

## Run it from source

```powershell
cd apps/studio-desktop
npm install
npm start
```

## Build an installer

```powershell
npm run dist:win     # Windows installer (.exe) in release/
npm run dist:mac     # macOS .dmg (build on a Mac)
npm run dist:linux   # Linux AppImage
```

Unsigned builds show a "Windows protected your PC" or macOS Gatekeeper
warning. Code signing (a Windows certificate, an Apple Developer ID) and an
update feed (`build.publish` in package.json) come before public release.

## What it does

- Opens Studio on mnueron.com in its own window; remembers size and position.
- File menu: Studio (Ctrl+1), Chat (Ctrl+2), Memories (Ctrl+3), Meet (Ctrl+4), Usage, Settings.
- Only Mnueron's pages open in the window. Other links (Stripe checkout, GitHub, docs elsewhere) open in your browser.
- `mnueron-studio://chat` style links open the app on that page.
- No internet: a local "Can't reach Mnueron" page with Try again.

## Co-work on a local folder

In Studio, choose **Open folder**, then a mode:

- **Investigate**: reads the project to answer a question. Changes nothing.
- **Co-work**: proposes edits. **Review changes** opens the app's own window with every change; only the files you tick are saved.
- **Fix until tests pass**: after one approval of the exact test command, saves changes, runs the tests (up to 6 times) and corrects itself.

**Undo** puts back what the last task changed, except files edited since. Each task stops at about $0.50.

The tools are shared with the VS Code extension: edit them in `sdks/vscode/src/runtime`, then `npm run sync`.

## Security

Co-work is asked for by the page but decided by the app. The page can only
request a task, a review or an undo, and only from `/studio`. The folder comes
from the system's folder dialog and isn't remembered between launches. Changes
and the test command are approved in local windows the website can't reach.
Secret files, `.git`, hooks, CI workflows and links out of the folder are refused.


Context isolation, sandbox and no Node in the page; the page sees only a
read-only `window.mnueronDesktop` description. Camera, microphone,
location and notifications are denied (Meet records with its own app).
One instance at a time. Auto-update only in packaged builds with a feed.

## Tests

```powershell
npm test
```

## Point it at another server

`MNUERON_STUDIO_URL=http://localhost:3000 npm start`
