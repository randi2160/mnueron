/**
 * Secret redaction at write time.
 *
 * Why: an AI agent that captures conversations will inevitably ingest a
 * conversation where the user pasted an API key. That key now sits in
 * plaintext SQLite at ~/.mnueron/memories.db. Bad. Redact at write time,
 * before content hits storage.
 *
 * Strategy:
 *   1. Pattern-match well-known secret formats (AWS, GitHub, OpenAI,
 *      Anthropic, Stripe, Slack, Google, JWT, etc.) and replace with
 *      stable placeholders like [REDACTED:aws_access_key].
 *   2. Catch private-key blocks (-----BEGIN ... PRIVATE KEY-----).
 *   3. Mask passwords and keys that have no format of their own by the name
 *      in front of them: Password=..., DB_PASSWORD=..., "apiKey": "...".
 *   4. Stamp metadata.redacted_count + metadata.redacted_kinds so the
 *      dashboard / agent can show "3 secrets redacted from this memory."
 *
 * Out of scope (for v1):
 *   - Generic high-entropy scanner. Tempting but creates false positives
 *     on hashes, UUIDs, base64-encoded data, etc. Most actual leaks are
 *     in known-format keys, so pattern matching covers the 90% case.
 *   - Reversing redaction (we never store the original).
 *
 * This module is intentionally pure (no DB / no network) so it can be
 * called from any save path and unit-tested trivially.
 */

export interface RedactResult {
  /** Content with all matched secrets replaced by placeholders. */
  content: string;
  /** Number of secrets redacted across all patterns. */
  count: number;
  /** Unique secret kinds found (for the dashboard's "what was redacted" badge). */
  kinds: string[];
}

interface Pattern {
  name: string;
  /** Must be a global RegExp — we rely on .replace's global behavior. */
  re: RegExp;
  /** Optional: if the secret should be partially preserved (e.g. prefix shown), set here. */
  redactWith?: (match: string) => string;
}

// Ordered most-specific-first. The first pattern that matches wins; later
// patterns won't see content that's already been replaced (because the
// placeholder doesn't look like any other pattern).
const PATTERNS: Pattern[] = [
  // Private key blocks (PEM format) — must run before single-line patterns
  // since the body of a key block can match many other regexes.
  {
    name: 'private_key',
    re: /-----BEGIN\s+(?:RSA|DSA|EC|OPENSSH|PGP|ENCRYPTED|PRIVATE)\s*(?:PRIVATE\s+)?KEY-----[\s\S]+?-----END\s+(?:RSA|DSA|EC|OPENSSH|PGP|ENCRYPTED|PRIVATE)\s*(?:PRIVATE\s+)?KEY-----/g,
  },

  // Anthropic
  { name: 'anthropic_key', re: /\bsk-ant-(?:api03|admin01)-[A-Za-z0-9_-]{80,120}\b/g },

  // OpenAI — handle both legacy sk-... and project-scoped sk-proj-...
  { name: 'openai_key', re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{40,255}\b/g },

  // GitHub: classic, fine-grained, server-to-server, user-to-server, refresh, OAuth
  { name: 'github_token', re: /\bgh[pousr]_[A-Za-z0-9_]{36,255}\b/g },

  // AWS access key + secret pair
  { name: 'aws_access_key', re: /\b(?:AKIA|ASIA|AIDA|AROA|ANPA|AGPA|AIPA|ANVA|ABIA|ACCA)[0-9A-Z]{16}\b/g },

  // Stripe — sk_live_, sk_test_, pk_live_, pk_test_, rk_live_, rk_test_
  { name: 'stripe_key', re: /\b(?:sk|pk|rk)_(?:test|live)_[A-Za-z0-9]{24,255}\b/g },

  // Slack — xoxb-, xoxp-, xoxa-, xoxr-, xoxs-
  { name: 'slack_token', re: /\bxox[abprs]-[0-9]{10,13}-[0-9]{10,13}-[A-Za-z0-9]{24,}\b/g },

  // Google API keys (AIza...) and OAuth
  { name: 'google_api_key', re: /\bAIza[A-Za-z0-9_-]{35}\b/g },
  { name: 'google_oauth_token', re: /\bya29\.[A-Za-z0-9_-]{40,}\b/g },

  // mnueron tokens (these end up in user-pasted commands; redact our own)
  { name: 'mnueron_token', re: /\bmnu_[A-Za-z0-9_-]{30,}\b/g },

  // JWTs — three base64url-encoded segments separated by dots
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },

  // Bearer-in-URL — common in cURL examples pasted into chats
  // Group 1 is what we keep ("token=" / "api_key=" etc), group 2 is redacted.
  {
    name: 'url_token_param',
    re: /\b(token|api[_-]?key|access[_-]?token|auth[_-]?token|bearer)=([A-Za-z0-9_.\-+/=]{16,})/gi,
    redactWith: (match: string) => {
      const eq = match.indexOf('=');
      return match.slice(0, eq + 1) + '[REDACTED:url_token_param]';
    },
  },

  // Generic Bearer header in HTTP/cURL: "Authorization: Bearer xxx"
  {
    name: 'authorization_bearer',
    re: /\bAuthorization:\s*Bearer\s+([A-Za-z0-9_.\-+/=]{16,})/gi,
    redactWith: (match: string) => {
      const idx = match.toLowerCase().indexOf('bearer ');
      const head = match.slice(0, idx + 7);
      return head + '[REDACTED:authorization_bearer]';
    },
  },

  // USER:PASSWORD@host in any address: https://, postgres://, mongodb+srv://, redis://
  // A number followed by a slash is a port, not a password.
  {
    name: 'url_basic_auth',
    re: /\b[a-z][a-z0-9+.-]{0,20}:\/\/[^:@\s/]{0,256}:(?!\d{1,5}\/)(?!\[REDACTED|\$|\{|<)[^\s"'`<>]{1,512}@/gi,
    redactWith: (match: string) => match.slice(0, match.indexOf(':', match.indexOf('://') + 3) + 1) + '[REDACTED:url_basic_auth]@',
  },
];

// ─── Values that are only recognisable by their name ─────────────────────
// `Password=...` in a connection string, `DB_PASSWORD=...`, `"apiKey": "..."`.
// A password has no format of its own, so the name in front of it decides.
const NAMED =
  /(?<![\w-])([\w.-]{0,80}?(?:passw(?:or)?d|pwd|passphrase|[_-]pass|secret(?:[_-]?access)?(?:[_-]?key)?|(?:api|access|account|private|signing|encryption)[_-]?key|(?:auth|access|refresh|api|bearer|bot|session)[_-]?token))(\\?["'`]?\s{0,3}[:=]\s{0,3})(?:\\"((?:(?!\\")[^\r\n]){1,1024})\\"|"((?:[^"\\\r\n]|\\.){1,1024})"|'((?:[^'\\\r\n]|\\.){1,1024})'|`([^`\r\n]{1,1024})`|([^\s"'`;]{1,1024}))/gi;

const PLACEHOLDER =
  /^(?:\[REDACTED|<|\$|\{|%[\w(]|\.{3}|your[-_ ]|change[-_]?(?:me|this)|replace[-_]?(?:me|this)|(?:x+|\*+|none|null|nil|true|false|undefined|string|str|text|required|optional|example|placeholder|password|passwd|secret|token)\W*$)/i;

/** The part of `value` to mask, or null when it is not a real password or key. */
function secretPart(name: string, sep: string, quoted: boolean, value: string, before: string, after: string): string | null {
  const isPassword = /(?:passw(?:or)?d|pwd|passphrase|pass)$/i.test(name);
  if (!quoted) {
    // Where the value ends, when something else follows without a space.
    const end = /[?&]$/.test(before) ? value.search(/&/) : value.search(/,(?=\w+=|$)|<\//);
    if (end >= 0) { after = value[end]; value = value.slice(0, end); }
  }
  if (!value || PLACEHOLDER.test(value) || value.toLowerCase() === name.toLowerCase()) return null;
  const digit = /\d/.test(value);
  if (/pwd$/i.test(name) && /^(?:[/~.]|[A-Za-z]:\\)/.test(value)) return null; // PWD is also the current folder
  if (/\?\s?["'`]$/.test(before)) return null; // code: a ? "password" : "text"
  if (/^(?:https?:\/\/|arn:)/i.test(value)) return null; // an address; a password inside it is masked by url_basic_auth
  if (quoted) {
    const spaces = value.trim().split(/\s+/).length - 1;
    if (spaces > 1 || (spaces === 1 && !digit)) return null; // a label or message
    if (isPassword) return value.length >= 4 && !(value.startsWith('/') && !digit) ? value : null;
    return !spaces && value.length >= 12 && (digit || value.length >= 32) ? value : null;
  }
  // Without quotes it can be code: password=getPassword(), password: string, password=db_password)
  if (/^(?:process|os|import|Deno|env|config|options|opts|req|args|body|this|self)[.!?[]/.test(value)) return null;
  if (/[()[\]{}]/.test(value) && /^[A-Za-z_][\w.]*[([)]/.test(value)) return null;
  if (/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(value) && !digit) return null;
  if (/^[,)]/.test(after) && /^[A-Za-z_]\w*$/.test(value) && !digit) return null;
  const tight = sep.includes('=') && (!/\s/.test(sep) || /;\s?$/.test(before));
  if (isPassword) {
    if (tight) return value.length >= 4 && !value.startsWith('=') ? value : null;
    return value.length >= 8 && digit && /[A-Za-z]/.test(value) ? value : null;
  }
  return value.length >= (tight ? 12 : 16) && digit && !value.startsWith('=') ? value : null;
}

function redactNamed(text: string, hit: (kind: string) => void): string {
  return text.replace(NAMED, (match: string, name: string, sep: string, ...rest: unknown[]) => {
    const values = rest.slice(0, 5) as Array<string | undefined>;
    const at = rest[5] as number;
    const i = values.findIndex((v) => v !== undefined);
    const value = values[i]!;
    const part = secretPart(name, sep, i < 4, value, text.slice(Math.max(0, at - 3), at), text[at + match.length] ?? '');
    if (part === null) return match;
    const kind = /(?:passw(?:or)?d|pwd|passphrase|pass)$/i.test(name) ? 'password' : 'secret_value';
    hit(kind);
    const from = match.indexOf(value, name.length + sep.length);
    return match.slice(0, from) + `[REDACTED:${kind}]` + match.slice(from + part.length);
  });
}

/**
 * Run every pattern over `content`, replacing matches. Returns the
 * redacted content + count + kinds found.
 */
export function redact(content: string): RedactResult {
  if (!content) return { content: content ?? '', count: 0, kinds: [] };

  let out = content;
  let count = 0;
  const kinds = new Set<string>();

  for (const p of PATTERNS) {
    // Reset lastIndex in case the same regex object is reused.
    p.re.lastIndex = 0;
    out = out.replace(p.re, (match: string) => {
      count++;
      kinds.add(p.name);
      return p.redactWith ? p.redactWith(match) : `[REDACTED:${p.name}]`;
    });
  }
  out = redactNamed(out, (kind) => { count++; kinds.add(kind); });
  return { content: out, count, kinds: [...kinds] };
}

/**
 * Convenience for callers that just want yes/no.
 */
export function containsSecret(content: string): boolean {
  for (const p of PATTERNS) {
    p.re.lastIndex = 0;
    if (p.re.test(content)) return true;
  }
  let found = false;
  redactNamed(content, () => { found = true; });
  return found;
}

type Maskable = { content: string; metadata?: Record<string, unknown> | null };

/**
 * A memory ready to be saved: secrets masked in the text and in its title.
 * Call it before the text is cut into chunks, or a secret on a cut stays readable.
 */
export function maskInput<T extends Maskable>(input: T): T {
  const text = redact(input.content);
  const title = typeof input.metadata?.title === 'string' ? redact(input.metadata.title) : null;
  const count = text.count + (title?.count ?? 0);
  if (count === 0) return input;
  const seen = input.metadata ?? {};
  return {
    ...input,
    content: text.content,
    metadata: {
      ...seen,
      ...(title ? { title: title.content } : {}),
      redacted_count: count + (Number(seen.redacted_count) || 0),
      redacted_kinds: [...new Set([...(Array.isArray(seen.redacted_kinds) ? seen.redacted_kinds : []), ...text.kinds, ...(title?.kinds ?? [])])],
    },
  };
}
