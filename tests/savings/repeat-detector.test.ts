/**
 * Unit tests for repeat-context savings. Pure functions only (no SQLite).
 * Run with: npx vitest run tests/savings
 */
import { describe, expect, it } from 'vitest';
import {
  buildRepeatEvents,
  newSession,
  summarizeRepeatRows,
} from '../../src/savings/repeat-detector.js';

const START = 1_000_000;
const OLD = START - 86_400_000; // saved a day before the session
const text = (tokens: number) => 'x'.repeat(tokens * 4);

describe('buildRepeatEvents', () => {
  it('ignores memories saved during this session', () => {
    const s = newSession(START);
    const rows = buildRepeatEvents(s, [{ id: 'a', content: text(10), created_at: START + 5 }], () => null);
    expect(rows).toHaveLength(0);
  });

  it('ignores memories with unknown age', () => {
    const s = newSession(START);
    expect(buildRepeatEvents(s, [{ id: 'a', content: text(10) }], () => null)).toHaveLength(0);
  });

  it('counts a standalone earlier memory as time saved but no tokens', () => {
    const s = newSession(START);
    const rows = buildRepeatEvents(s, [{ id: 'a', content: text(50), created_at: OLD }], () => null);
    expect(rows[0]).toMatchObject({ first_in_session: 1, tokens_returned: 50, tokens_baseline: 50 });
  });

  it('uses whole-source size as the baseline for a chunk', () => {
    const s = newSession(START);
    const rows = buildRepeatEvents(
      s,
      [{ id: 'c1', namespace: 'ns', source_ref: 'doc.md', content: text(100), created_at: OLD }],
      (ns, ref) => (ns === 'ns' && ref === 'doc.md' ? 2000 : null),
    );
    expect(rows[0]).toMatchObject({ tokens_returned: 100, tokens_baseline: 2000 });
  });

  it('counts each source once per session; later recalls add cost only', () => {
    const s = newSession(START);
    const mem = { id: 'c1', namespace: 'ns', source_ref: 'doc.md', content: text(100), created_at: OLD };
    const src = () => 2000;
    const first = buildRepeatEvents(s, [mem], src);
    const again = buildRepeatEvents(s, [{ ...mem, id: 'c2' }], src);
    expect(first[0].first_in_session).toBe(1);
    expect(again[0]).toMatchObject({ first_in_session: 0, tokens_baseline: 0, tokens_returned: 100 });
  });

  it('starts fresh in a new session', () => {
    const mem = { id: 'a', content: text(10), created_at: OLD };
    buildRepeatEvents(newSession(START), [mem], () => null);
    const rows = buildRepeatEvents(newSession(START), [mem], () => null);
    expect(rows[0].first_in_session).toBe(1);
  });
});

describe('summarizeRepeatRows', () => {
  it('nets returned tokens against whole sources and estimates time', () => {
    const rows = [
      { session_id: 's1', first_in_session: 1 as const, tokens_returned: 100, tokens_baseline: 2000, model_id: 'gpt-4o' },
      { session_id: 's1', first_in_session: 0 as const, tokens_returned: 100, tokens_baseline: 0, model_id: 'gpt-4o' },
      { session_id: 's2', first_in_session: 1 as const, tokens_returned: 50, tokens_baseline: 50, model_id: 'gpt-4o' },
    ];
    const sum = summarizeRepeatRows(rows, 'gpt-4o', 30);
    expect(sum.context_carried_over).toBe(2);
    expect(sum.sessions).toBe(2);
    expect(sum.tokens_saved).toBe(2050 - 250);
    expect(sum.minutes_saved_estimate).toBe(1);
    // 1,800 tokens at $2.50 per 1M input tokens.
    expect(sum.dollars_saved).toBeCloseTo(0, 2);
  });

  it('never reports negative savings', () => {
    const rows = [
      { session_id: 's1', first_in_session: 1 as const, tokens_returned: 50, tokens_baseline: 50, model_id: null },
      { session_id: 's1', first_in_session: 0 as const, tokens_returned: 50, tokens_baseline: 0, model_id: null },
    ];
    const sum = summarizeRepeatRows(rows, 'gpt-4o', 20);
    expect(sum.tokens_saved).toBe(0);
    expect(sum.dollars_saved).toBe(0);
  });
});
