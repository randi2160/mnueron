// Copied from sdks/vscode/src/runtime by scripts/sync-runtime.mjs. Edit it there, then run: npm run sync
/**
 * Local runtime: the test runner. Finds the project's test command, runs it
 * on the developer's machine only after they confirm the exact command, and
 * turns the output into a short failure summary Studio's Debug mode can use.
 *
 * The pure parts (detection, summary) are exported for tests; runTests is the
 * only part that starts a process.
 */
import { spawn, spawnSync } from 'node:child_process';

import { redactSecrets } from './secrets.js';

export interface TestCommand { command: string; label: string }

/**
 * The test command for a workspace, from the files at its root. `files` maps
 * a root file name to its text (only package.json's text is read). Pure.
 */
export function detectTestCommand(files: Record<string, string | undefined>): TestCommand | null {
  const pkg = files['package.json'];
  if (pkg !== undefined) {
    try {
      const j = JSON.parse(pkg) as { scripts?: Record<string, string> };
      const scripts = j.scripts ?? {};
      const script = ['test:unit', 'test'].find((s) => typeof scripts[s] === 'string' && !/no test specified/i.test(scripts[s]));
      if (script) {
        const pm = 'pnpm-lock.yaml' in files ? 'pnpm' : 'yarn.lock' in files ? 'yarn' : 'bun.lockb' in files ? 'bun' : 'npm';
        const command = pm === 'npm' ? (script === 'test' ? 'npm test' : `npm run ${script}`) : `${pm} ${script === 'test' ? 'test' : `run ${script}`}`;
        return { command, label: `${script} (package.json)` };
      }
    } catch { /* not valid JSON: try the others */ }
  }
  if ('pytest.ini' in files || 'conftest.py' in files || /\[tool\.pytest/.test(files['pyproject.toml'] ?? '')) return { command: 'python -m pytest -q', label: 'pytest' };
  if ('go.mod' in files) return { command: 'go test ./...', label: 'go test' };
  if ('Cargo.toml' in files) return { command: 'cargo test', label: 'cargo test' };
  if ('pom.xml' in files) return { command: 'mvn -q test', label: 'maven' };
  if ('build.gradle' in files || 'build.gradle.kts' in files) return { command: './gradlew test', label: 'gradle' };
  return null;
}

/** Root files detectTestCommand looks at. */
export const DETECT_FILES = ['package.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'pytest.ini', 'conftest.py', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'pom.xml', 'build.gradle', 'build.gradle.kts'];

const FAIL_LINE = /^(not ok\b|\s*not ok\b|FAIL\b|✗|×|✕|\s*●|FAILED\b|ERROR\b|E\s{2,}|--- FAIL|panicked at|thread '.*' panicked|AssertionError|Error:|TypeError:|ReferenceError:|SyntaxError:|\s+at .+:\d+:\d+\)?$|\s*(expected|actual|received)\b|\s*[-+] )/i;

/**
 * The useful part of a test run for debugging: failing tests, assertion
 * messages and the first stack lines, with secrets masked. Falls back to the
 * end of the output. Pure.
 */
export function failureSummary(output: string, max = 8000): string {
  const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '');
  const lines = clean.split('\n');
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (FAIL_LINE.test(l)) for (let j = Math.max(0, i - 2); j <= Math.min(lines.length - 1, i + 4); j++) keep.add(j);
  });
  let text: string;
  if (keep.size === 0) {
    text = lines.slice(-80).join('\n');
  } else {
    let out = '', last = -2;
    for (const i of [...keep].sort((a, b) => a - b)) {
      if (i !== last + 1 && out) out += '…\n';
      out += lines[i] + '\n';
      last = i;
    }
    // Totals ("# fail 2", "Tests: 3 failed") help the model see the scale.
    const totals = lines.filter((l) => /(^# (pass|fail)|tests?:|passed|failed|failures?:)/i.test(l)).slice(-4);
    text = out + (totals.length ? '\n' + totals.join('\n') : '');
  }
  return redactSecrets(text.length > max ? text.slice(0, max) + '\n…(trimmed)' : text).text;
}

export interface TestRun { exitCode: number | null; output: string; timedOut: boolean; ms: number }

export const MAX_OUTPUT_CHARS = 400_000;

/** Run the confirmed command in the workspace folder. Output is capped; the process is killed at the timeout. */
export function runTests(command: string, cwd: string, opts: { timeoutMs?: number; onOutput?: (chunk: string) => void; signal?: AbortSignal } = {}): Promise<TestRun> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    // Own process group (POSIX) so stopping it also stops what the shell started.
    const child = spawn(command, { cwd, shell: true, detached: process.platform !== 'win32', windowsHide: true, env: { ...process.env, CI: '1', FORCE_COLOR: '0' } });
    let output = '';
    let timedOut = false;
    const take = (b: Buffer) => {
      const s = b.toString();
      opts.onOutput?.(s);
      if (output.length < MAX_OUTPUT_CHARS) output += s.slice(0, MAX_OUTPUT_CHARS - output.length);
    };
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    // Stop the whole tree: the shell and the test process it started.
    const kill = () => {
      if (child.pid === undefined || child.exitCode !== null) return;
      try {
        if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
        else process.kill(-child.pid, 'SIGTERM');
      } catch {
        try { child.kill('SIGTERM'); } catch { /* already gone */ }
      }
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, opts.timeoutMs ?? 5 * 60_000);
    opts.signal?.addEventListener('abort', kill, { once: true });
    child.on('error', (e) => { output += `\n${e.message}`; });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, output, timedOut, ms: Date.now() - t0 });
    });
  });
}
