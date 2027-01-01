# SDK, extension and self-hosted server changes

## Not released yet

The local server and local memory changes are in `mnueron` 0.7.1 on npm (2027-01-01).

### Security
- Java SDK: Jackson 2.18.13 instead of 2.18.2, which has 13 known problems.
- **The local server (`mnueron dashboard`) no longer answers websites.** It had no login and
  answered every page open in your browser, so a website could read or add memories while it was
  running. It now answers its own page, browser extensions and programs. If another page of yours
  needs it, set `MNUERON_DASHBOARD_ORIGINS` (and `MNUERON_DASHBOARD_HOSTS` for another name),
  separated by commas.
- **The extension keeps your token on this computer.** It was in the browser's synced storage, so it
  was copied to your other devices. After the update, other computers ask for it once. Scripts on
  chat pages can no longer see the token or change settings.

### Local memory
- `npm test` uses a temporary local database. It used the account that the computer was connected to,
  and left made-up memories there.
- **`metadata_filter` works.** It always failed in local mode, with an error in the dashboard API and
  silently elsewhere: the Claude Code hook never found a project's latest session summaries.
- Search by meaning now keeps to date and metadata filters. It only kept to the namespace.
- A `metadata_filter` that isn't a JSON object is an error instead of being ignored.

### Extension 0.3.0
- One build for Chrome and Microsoft Edge.
- Shortcuts work now: Alt+Shift+M opens mnueron, Alt+Shift+S saves the chat. The Options page showed
  shortcuts that didn't exist.
- Importing or moving more than 60 memories waits for the server's limit instead of failing.
- No Save button on Gemini, where saving isn't possible yet.

### Python SDK 0.5.0, TypeScript SDK 0.5.0, .NET SDK 0.5.0
- `user_id` / `userId` on save, search and list. The client checks each answer again.
- New: `recall`, runbooks, prompts, batch changes, history, feedback, all pages.
- Retries that are safe, `Retry-After`, error codes, logging without tokens or text.
- `client.memory.add(...)` style in Python and TypeScript.
- Everything that worked before works the same, with these exceptions:
  - Python: `health()` gives `False` when the server can't be reached; it raised an error.
  - TypeScript: refuses to run in a web page, and CommonJS is in `dist/cjs/`.
  - .NET: the client no longer changes an `HttpClient` you pass in, and there is a second file,
    `Operations.g.cs`. .NET 8 or later.

### Java SDK 0.1.0 and Go SDK 0.1.0
- First versions, experimental.

### Self-hosted server
- `schema.sql` loads on a plain PostgreSQL. It stopped at the first table that used `citext`.
- The routes are also under `/api`, where the SDKs look.
- New: changing a memory, bulk search, keyword search and filters on the list. A `metadata_filter`
  that isn't valid is an error.
- An id that isn't valid gives 404 at once; the request used to hang. Errors no longer show database details.
- Lists of docs no longer include the text of most of them.

### API contract
- `openapi.yaml` 1.0.0 describes what the servers do. The old one named paths and answers the hosted
  service doesn't have.
