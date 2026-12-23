/** Remember the window's size and position between launches. Pure helpers plus a small file store. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export interface WindowState { x?: number; y?: number; width: number; height: number; maximized: boolean }

export const DEFAULT_STATE: WindowState = { width: 1280, height: 860, maximized: false };

/** A saved state, kept only if it is on one of the current displays and sensibly sized. Pure. */
export function validState(saved: unknown, displays: { x: number; y: number; width: number; height: number }[]): WindowState {
  if (!saved || typeof saved !== 'object') return { ...DEFAULT_STATE };
  const s = saved as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined);
  const width = Math.max(800, Math.min(num(s.width) ?? DEFAULT_STATE.width, 10_000));
  const height = Math.max(560, Math.min(num(s.height) ?? DEFAULT_STATE.height, 10_000));
  const x = num(s.x), y = num(s.y);
  const visible = x !== undefined && y !== undefined && displays.some((d) =>
    x + 100 > d.x && x < d.x + d.width - 100 && y >= d.y - 10 && y < d.y + d.height - 50);
  return { width, height, maximized: s.maximized === true, ...(visible ? { x, y } : {}) };
}

export function loadState(file: string, displays: { x: number; y: number; width: number; height: number }[]): WindowState {
  try { return existsSync(file) ? validState(JSON.parse(readFileSync(file, 'utf8')), displays) : { ...DEFAULT_STATE }; } catch { return { ...DEFAULT_STATE }; }
}

export function saveState(file: string, state: WindowState): void {
  try { writeFileSync(file, JSON.stringify(state)); } catch { /* not fatal */ }
}
