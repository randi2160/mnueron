/**
 * The one place where browsers differ, or where it matters which part of the
 * extension is asking. Chrome and Edge run the same files; see
 * docs/sdk/BROWSER_EXTENSION_ARCHITECTURE.md.
 */

/** Settings that stay on this computer. The browser's sync copies the rest to your other devices. */
const LOCAL_ONLY = ['hosted_token'];

const isLocal = (k) => LOCAL_ONLY.includes(k);

/** Read settings. Moves a token that an older version left in sync storage. */
export async function readSettings(defaults) {
  const keys = Object.keys(defaults);
  const [synced, local] = await Promise.all([
    chrome.storage.sync.get(keys),
    chrome.storage.local.get(LOCAL_ONLY),
  ]);
  const old = Object.fromEntries(Object.entries(synced).filter(([k, v]) => isLocal(k) && v));
  if (Object.keys(old).length) {
    for (const k of Object.keys(old)) local[k] ??= old[k];
    await chrome.storage.local.set(pick(local, LOCAL_ONLY));
    await chrome.storage.sync.remove(LOCAL_ONLY);
  }
  return { ...defaults, ...synced, ...pick(local, LOCAL_ONLY) };
}

export async function writeSettings(patch) {
  const local = pick(patch, LOCAL_ONLY);
  const synced = Object.fromEntries(Object.entries(patch).filter(([k]) => !isLocal(k)));
  if (Object.keys(local).length) await chrome.storage.local.set(local);
  if (Object.keys(synced).length) await chrome.storage.sync.set(synced);
}

function pick(o, keys) {
  return Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
}

/** What the scripts on claude.ai, chatgpt.com and gemini.google.com may ask for. */
const PAGE_MAY_ASK = new Set([
  'mnueron:capture', 'mnueron:auto_capture_event', 'mnueron:get_settings', 'mnueron:open_options',
  'mnueron:recall_unified', 'mnueron:recall_assist', 'mnueron:suggestion_outcome',
]);

/** True for our own popup and options page, false for a script on a web page. */
export function fromExtensionPage(sender) {
  if (!sender?.tab) return true;
  const own = chrome.runtime.getURL?.('');
  return !!own && !!sender.url?.startsWith(own);
}

export function mayAsk(type, sender) {
  return fromExtensionPage(sender) || PAGE_MAY_ASK.has(type);
}

/** A script on a web page learns whether there is a token, never the token. */
export function settingsFor(sender, settings) {
  return fromExtensionPage(sender) ? settings : { ...settings, hosted_token: settings.hosted_token ? '(hidden)' : '' };
}

/** Wait, and keep the service worker alive: an idle one is stopped after 30 seconds. */
export async function wait(ms) {
  for (let left = ms; left > 0; left -= 10_000) {
    await new Promise((r) => setTimeout(r, Math.min(left, 10_000)));
    if (left > 10_000) await chrome.storage.local.get('keepalive');
  }
}
