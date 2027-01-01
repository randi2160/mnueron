# Microsoft Edge Add-ons: submission checklist

Requirements read on 2027-01-01 from
[Publish a Microsoft Edge extension](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/publish/publish-extension)
and the [developer policies](https://learn.microsoft.com/legal/microsoft-edge/extensions/developer-policies).
Look again on the day you submit.

## Before

- [ ] The Edge job in the "Browser extension" workflow is green for the commit you submit
- [ ] `npm run package:edge` → `dist-extension/mnueron-edge-0.3.0.zip`
- [ ] Used it by hand in Edge on the real claude.ai and chatgpt.com, with a chat that holds nothing private
- [ ] <https://www.mnueron.com/privacy> opens, and says what the extension reads, where it sends it, and that the token stays on the computer
- [ ] A Partner Center account that can publish to Edge
- [ ] Founder approval

## Store page

| Field | Needs | Ours |
| --- | --- | --- |
| Name and short description | From the manifest | In the package, without "Chrome" |
| Description | 250 to 10,000 characters | "Detailed description" in `extension/CHROME_STORE_LISTING.md` |
| Logo | Square, 300 × 300 advised, at least 128 × 128 | `extension/icons/icon-128.png`. **To do: a 300 × 300 version** |
| Small tile (optional) | 440 × 280 | `extension/store-assets/promo-440x280.png` |
| Large tile (optional) | 1400 × 560 PNG | `extension/store-assets/promo-1400x560.png` |
| Screenshots (optional, up to 6) | 640 × 480 or 1280 × 800 | **To do in Edge, on a real chat with made-up content.** `SCREENSHOTS=folder node tests/extension/browser.mjs edge` makes one of the options page |
| Search terms (optional) | At most 7, 30 characters each, 21 words together | ai memory, chatgpt history, claude history, save ai chats, prompt library |
| Category | One | Productivity |
| Website, support | Your own pages | https://www.mnueron.com, support@mnueron.com |

## Privacy page

**Single purpose:** Saves the user's own AI conversations to a memory store the user
controls, and finds them again.

**Why each permission**

| Permission | Reason |
| --- | --- |
| `storage` | Keeps settings and the user's token, and remembers which messages were already saved |
| `activeTab` | Reads the open chat when the user clicks Save |
| `tabs` | Finds the chat tab to save or import from, and shows the right buttons for that site |
| claude.ai, chatgpt.com, chat.openai.com | Read the conversation the user saves; show the user's memories next to the prompt |
| gemini.google.com | Show the user's memories next to the prompt. Chats there aren't read |
| mnueron.com | Save to and search the user's own hosted account |
| localhost, 127.0.0.1 | Save to and search Mnueron on the user's own computer |

**Remote code:** No.

**Data used:** authentication information (the token), personal communications and website
content (the chats the user saves). Not sold, not used for anything else. This must say the
same as the privacy policy.

## Notes for the reviewer

> No account is needed to test. Install Node.js 20 or later, run `npm install -g mnueron`,
> then `mnueron dashboard`. Open claude.ai or chatgpt.com, open a chat and press Save
> (bottom right). The chat appears at http://localhost:3122. To test the hosted version,
> create a free account at www.mnueron.com and paste a token under Options.

This needs the npm release that goes with this version. Don't put a real token in the notes.

## After

- [ ] Review takes up to seven business days
- [ ] Install from the store and save one chat
- [ ] Only now say on the website and in the README that Edge is supported, with the link
