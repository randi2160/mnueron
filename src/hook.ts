#!/usr/bin/env node
/**
 * Fast entry point for Claude Code hooks (`node dist/hook.js hook <event>`).
 *
 * Claude Code gives SessionEnd hooks about 1.5 seconds, and the full CLI takes
 * longer than that just to load. So session-end is handled here with nothing
 * but Node built-ins: read the event, start the save in a detached process,
 * and exit. Every other event loads the hook runtime on demand.
 */
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2).filter((a) => a !== '--source=mnueron-hook');
if (args[0] === 'hook') args.shift();
const [sub, ...rest] = args;

async function readStdin(limitMs: number): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  await Promise.race([
    new Promise<void>((res) => {
      process.stdin.on('data', (c) => chunks.push(Buffer.from(c)));
      process.stdin.on('end', () => res());
      process.stdin.on('error', () => res());
    }),
    new Promise((r) => setTimeout(r, limitMs)),
  ]);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<void> {
  if (sub === 'session-end') {
    const off = (v?: string) => v !== undefined && ['0', 'false', 'off', 'no'].includes(v.toLowerCase());
    if (off(process.env.MNUERON_HOOKS) || off(process.env.MNUERON_HOOK_SAVE)) return;
    let input: { session_id?: string; transcript_path?: string; cwd?: string; reason?: string } = {};
    try { input = JSON.parse((await readStdin(800)) || '{}'); } catch { return; }
    if (!input.transcript_path) return;
    const cli = resolve(dirname(fileURLToPath(import.meta.url)), 'cli.js');
    const child = spawn(process.execPath, [cli, 'hook', 'save', '--transcript', input.transcript_path, '--session', input.session_id ?? '', '--event', `SessionEnd:${input.reason ?? 'other'}`, '--cwd', input.cwd ?? process.cwd()], {
      detached: true, stdio: 'ignore', env: process.env, windowsHide: true,
    });
    child.unref();
    return;
  }
  const { runHook } = await import('./hooks/run.js');
  await runHook(sub ?? '', rest);
}

main().catch((e) => process.stderr.write(`[mnueron hook] skipped: ${(e as Error)?.message ?? e}\n`)).finally(() => process.exit(0));
