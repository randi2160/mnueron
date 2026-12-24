// Copied from sdks/vscode/src/runtime by scripts/sync-runtime.mjs. Edit it there, then run: npm run sync
/**
 * Local runtime: the secret filter. Workspace code goes to Studio only after
 * secret files are skipped and secret-looking values are masked. Pure.
 */

/** Files never read or sent: env files, keys, credentials. */
const SECRET_PATH = [
  /(^|\/)\.env(\..*)?$/i,
  /(^|\/)\.(npmrc|pypirc|netrc|pgpass|git-credentials)$/i,
  /(^|\/)(id_rsa|id_ed25519|id_ecdsa|id_dsa)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore|ppk|kdbx|asc|gpg)$/i,
  /(^|\/)(secrets?|credentials?)(\.[a-z0-9]+)?$/i,
  /(^|\/)\.aws\/|(^|\/)\.ssh\/|(^|\/)\.gnupg\//i,
  /(^|\/)[^/]*(service[-_]?account|firebase[-_]adminsdk)[^/]*\.json$/i,
];

export function isSecretPath(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  return SECRET_PATH.some((re) => re.test(p));
}

/** Patterns for credentials that appear inside ordinary files. */
const SECRET_VALUE: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[private key removed]"],
  [/\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}/g, "[api key removed]"],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/g, "[stripe key removed]"],
  [/\bwhsec_[A-Za-z0-9]{10,}/g, "[webhook secret removed]"],
  [/\bmnu_[a-f0-9]{16,}/gi, "[mnueron token removed]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[aws key removed]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, "[github token removed]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[github token removed]"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, "[slack token removed]"],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "[google key removed]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[jwt removed]"],
  // postgres://user:password@host → keep user and host, drop the password
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+):[^\s@/]+@/gi, "$1:[password removed]@"],
  // KEY = "value" style assignments for names that look secret
  [/\b([A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*)\s*[:=]\s*(["']?)[^\s"']{6,}\2/g, "$1=[removed]"],
];

/** Mask secret-looking values. Returns the text and how many were masked. */
export function redactSecrets(text: string): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const [re, repl] of SECRET_VALUE) {
    out = out.replace(re, (...args) => {
      count++;
      return repl.replace(/\$(\d)/g, (_, n) => String(args[Number(n)] ?? ""));
    });
  }
  return { text: out, count };
}
