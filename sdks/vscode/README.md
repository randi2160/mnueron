# mnueron — VS Code extension

Save, search, and inject AI memories from inside VS Code. Works
alongside GitHub Copilot, Cursor, Cline, or any other AI assistant —
mnueron is the *memory*, not the AI.

> **Already using Cursor or Cline?** Those AIs read mnueron natively via
> MCP — this extension is **complementary**, giving you a sidebar to
> browse memories and shortcuts to save selections. Useful even when
> your AI already has memory access.
>
> **Using GitHub Copilot?** Copilot doesn't speak MCP. This extension is
> how you give Copilot users mnueron — they can hit Cmd+Shift+R to
> recall context, paste it into the Copilot chat, and have it use the
> recalled memory.

## What you get

- **Sidebar memory list** (activity bar → mnueron). Shows your 25 most
  recent memories in the active namespace. Click any to open in a peek
  view.
- **Save selection** — `Cmd+Shift+M` (mac) / `Ctrl+Shift+M` (win).
  Saves the current editor selection as a memory, tagged with the file
  language. With no selection, prompts you for content via input box.
- **Recall** — `Cmd+Shift+R` / `Ctrl+Shift+R`. QuickPick search;
  picking a result inserts it at the cursor (or copies to clipboard
  with no editor).
- **Namespace switcher** in the status bar.
- **Ambient context** (optional): when you open a file, mnueron quietly
  searches for related memories and shows a count in the status bar.

## Mnueron Studio (new in 0.2.0)

Chat inside VS Code that uses your Mnueron memory as context. It runs on the same Studio backend as the web app, so the same allowance, billing and own-key settings apply.

- **Studio panel** (Mnueron sidebar → Studio): ask questions; answers draw on your saved memories, runbooks and decisions.
- **Include selection**: send the code you've selected, with its file name and language.
- **Insert / Copy** on every code block in an answer.
- **Model picker** in the status bar (`Studio: Auto`): Auto, or a specific model available to your workspace.
- **`mnueron: Studio usage`**: this period's spend and allowance, with a link to the full report.

**Modes** (picker at the bottom of Studio): **Chat**, **Ask** (explain this code), **Plan** (steps before building), **Build**, **Debug** (root cause, then the fix), **Refactor**, **Review** (findings, most severe first) and **Test**. Code modes send relevant code from your workspace: the open file or selection plus a few related files. Only in trusted workspaces; `.env`, keys and credential files are never read, and secret-looking values are masked before anything leaves your machine. Untick **Workspace code** to send none.

**Changes across files:** in Build, Debug, Refactor and Test, Studio can propose changes to several files. **Review N file changes** opens each one as a diff; you choose **Apply**, **Skip** or **Stop** per file. A file you edited during the review is skipped, and applied changes stay unsaved so you can check them and undo.

**Developer mode**
- **Open Studio** as a full editor tab beside your code: `Ctrl+Alt+M` (`Cmd+Alt+M` on Mac), or the ✨ button on any file.
- **Right-click → Mnueron Studio:** Ask Studio… (`Ctrl+Alt+K`), Explain, Fix, Write tests.
- **Apply** on a code block shows Studio's change as a side-by-side diff first; your file changes only when you click Apply.
- **Investigate** (or `mnueron: Investigate this project`): Studio looks through your project by itself to answer a question. It can list, search and read files in the open, trusted folder, and nothing else: it can't change files or run commands. Code it opens is sent to the AI model; `.env`, keys, credential files and `.git` are refused, and secret-looking values are masked. Each step is shown, **Stop** ends it, and `mnueron.studio.taskBudgetUsd` (default $0.50) caps the cost of a task.
- **Co-work** (or `mnueron: Co-work`): like Investigate, but Studio can also fix, change or translate code across up to 20 files. Its edits stay in memory: **Review** opens each one as a diff and you choose Apply, Skip, Apply all or Stop. **Undo** puts the files back. A file that changed since Studio read it is skipped. It never edits `.git`, `.vscode`, hooks, CI workflows, `node_modules` or secret files, and it can't run commands.
- **Fix until tests pass** (or `mnueron: Fix until tests pass`): Studio changes code, runs your tests and corrects itself, up to 6 runs. It asks once per task and shows the exact command. After that it saves changes to your files and the tests run code you haven't reviewed, so use it on projects you trust, ideally with your work committed. **View changes** and **Undo** cover the whole task, even after a restart. The pass or fail shown comes from the last test run, not from the AI. It can't change the command, or files such as `package.json` that decide what the command does.
- **Image mode** (or `mnueron: Generate an image`): makes a picture from your description with your workspace's own OpenAI key. Only the description is sent, never code. OpenAI bills your account and the cost is shown under the image. The image isn't stored, so use **Save…** to keep it.
- **Notes used** under each answer: the memories Studio relied on, numbered as the answer cites them.
- **Saved chats:** your Studio chats are saved and shared with the web app. `mnueron: Open saved Studio chat` reopens one, including chats started on mnueron.com.
- **mnueron: Show Studio log** shows each request and the reason for any failure.

Studio needs **hosted mode** (`mnueron.mode` = `hosted`), **`mnueron: Sign in`** with your API token, and Studio enabled on your workspace (see Mnueron → Studio on the web). Your token is stored in VS Code's secure storage and never sent to the chat panel itself.

## Setup

### Local mode (free, no account)

1. Install the [mnueron CLI](https://www.npmjs.com/package/mnueron):
   ```bash
   npm install -g mnueron
   ```
2. Start the local dashboard server in a terminal (or via the CLI's
   setup wizard):
   ```bash
   mnueron dashboard
   ```
3. In VS Code Settings → mnueron, leave `mnueron.mode` as `local`.

The extension talks to `127.0.0.1:3122` (no auth needed) — all your
memories stay on your machine at `~/.mnueron/memories.db`.

### Hosted mode (sync across machines)

1. Sign up at <https://www.mnueron.com>.
2. Issue a token at `/account-settings/tokens` (copy the `mnu_...` string).
3. In VS Code Settings → mnueron:
   - Set `mnueron.mode` to `hosted`.
   - Paste the token into `mnueron.apiToken`.

## Configuration

| Setting | Default | Description |
| --- | --- | --- |
| `mnueron.mode` | `local` | `local` (CLI dashboard) or `hosted` (mnueron.com) |
| `mnueron.hostedUrl` | `https://www.mnueron.com` | Override for self-hosting |
| `mnueron.localUrl` | `http://127.0.0.1:3122` | Local CLI dashboard URL |
| `mnueron.apiToken` | `""` | Bearer token (hosted mode only) |
| `mnueron.activeNamespace` | `vscode` | Namespace for saves from this editor |
| `mnueron.ambientContext` | `false` | Search for related memories when opening files |

## Workflow examples

**Capture a design decision while you're editing:**
1. Select the relevant code lines.
2. Hit `Cmd+Shift+M` (or right-click → "mnueron: Save selection as memory").
3. Memory is saved with file path + language metadata; you can recall it later by file name or by content.

**Recall context before asking Copilot a question:**
1. Hit `Cmd+Shift+R`.
2. Type a few words ("auth approach", "rate limit").
3. Pick a result; it's inserted at the cursor (paste into Copilot's chat panel as context).

**Pull yesterday's notes into a fresh planning doc:**
1. Open `Cmd+Shift+P` → "mnueron: Open dashboard in browser".
2. From the dashboard, use the Context Builder to multi-select and
   copy-as-prompt.

## Building from source

```bash
git clone https://github.com/randi2160/mnueron.git
cd mnueron/sdks/vscode
npm install
npm run build
```

Then either:

- **Run a dev instance**: Open the folder in VS Code, press `F5` to launch an Extension Development Host.
- **Build a VSIX**: `npx vsce package` → install the resulting `.vsix` via "Install from VSIX…" in VS Code's command palette.

## What's NOT here yet

- No automatic git-commit capture (planned for v0.2)
- No CodeLens "you wrote N memories about this file" (planned for v0.2)
- No marketplace publication yet — install via VSIX for now
- No remote dev container support (works locally only)

PRs welcome.

## License

MIT.
