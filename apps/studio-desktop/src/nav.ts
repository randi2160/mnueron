/**
 * Where the Studio window may go. Mnueron's own pages open in the app;
 * everything else (docs on other sites, Stripe checkout, GitHub, mail links)
 * opens in the default browser. Pure, so it can be tested without Electron.
 */
export const APP_ORIGIN = process.env.MNUERON_STUDIO_URL?.replace(/\/$/, '') || 'https://www.mnueron.com';

const APP_HOSTS = new Set(['www.mnueron.com', 'mnueron.com']);

/** Pages inside the app, by name, for the menu and mnueron-studio:// links. */
export const PAGES: Record<string, string> = {
  studio: '/studio',
  chat: '/dashboard/chat',
  memories: '/dashboard/memories',
  meet: '/dashboard/meet',
  usage: '/dashboard/studio#usage',
  settings: '/account-settings',
  login: '/login',
};

export function appUrl(page: keyof typeof PAGES | string = 'studio'): string {
  return APP_ORIGIN + (PAGES[page] ?? PAGES.studio);
}

/** True when the URL is one of Mnueron's own https pages (or the configured dev origin). */
export function isAppUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  // Links with embedded credentials are a phishing trick: never in the window.
  if (u.username || u.password) return false;
  const origin = new URL(APP_ORIGIN);
  if (u.origin === origin.origin) return true;
  return u.protocol === 'https:' && APP_HOSTS.has(u.hostname);
}

/** The one page that may ask for co-work. */
export function isStudioPage(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.origin === new URL(APP_ORIGIN).origin && !u.username && !u.password && u.pathname.replace(/\/$/, '') === '/studio';
  } catch { return false; }
}

/** Links safe to hand to the OS browser: http(s) and mailto only, never file:, javascript: or custom schemes. */
export function isExternalOpenable(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:';
  } catch {
    return false;
  }
}

/**
 * mnueron-studio://<page>[/rest] → the app page to open, or null. Only known
 * pages and in-app paths are allowed, so a link can't send the window
 * somewhere else.
 */
export function deepLinkTarget(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'mnueron-studio:') return null;
  const page = (u.hostname || u.pathname.replace(/^\/+/, '').split('/')[0] || 'studio').toLowerCase();
  if (!(page in PAGES)) return null;
  return appUrl(page);
}
