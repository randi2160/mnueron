/** Line diff for the review window. Pure. */
export interface DiffLine { t: ' ' | '+' | '-' | '…'; s: string; a?: number; b?: number }

/** Changed lines with a little context. Very large rewrites show as all-removed then all-added. */
export function diffLines(before: string, after: string, context = 3): DiffLine[] {
  const split = (s: string) => { const l = s.replace(/\r\n/g, '\n').split('\n'); if (l[l.length - 1] === '') l.pop(); return l; };
  const A = split(before), B = split(after);
  let head = 0; while (head < A.length && head < B.length && A[head] === B[head]) head++;
  let tail = 0; while (tail < A.length - head && tail < B.length - head && A[A.length - 1 - tail] === B[B.length - 1 - tail]) tail++;
  const n = A.length - head - tail, m = B.length - head - tail;
  const all: DiffLine[] = [];
  for (let i = 0; i < head; i++) all.push({ t: ' ', s: A[i], a: i + 1, b: i + 1 });
  if (n * m <= 4_000_000) {
    const w = m + 1, L = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = A[head + i] === B[head + j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[head + i] === B[head + j]) { all.push({ t: ' ', s: A[head + i], a: head + i + 1, b: head + j + 1 }); i++; j++; }
      else if (i < n && (j >= m || L[(i + 1) * w + j] >= L[i * w + j + 1])) { all.push({ t: '-', s: A[head + i], a: head + i + 1 }); i++; }
      else { all.push({ t: '+', s: B[head + j], b: head + j + 1 }); j++; }
    }
  } else {
    for (let i = 0; i < n; i++) all.push({ t: '-', s: A[head + i], a: head + i + 1 });
    for (let j = 0; j < m; j++) all.push({ t: '+', s: B[head + j], b: head + j + 1 });
  }
  for (let k = 0; k < tail; k++) all.push({ t: ' ', s: A[head + n + k], a: head + n + k + 1, b: head + m + k + 1 });
  const keep = new Uint8Array(all.length);
  all.forEach((l, i) => { if (l.t !== ' ') for (let k = Math.max(0, i - context); k <= Math.min(all.length - 1, i + context); k++) keep[k] = 1; });
  const out: DiffLine[] = [];
  let gap = false;
  all.forEach((l, i) => { if (keep[i]) { if (gap && out.length) out.push({ t: '…', s: '' }); gap = false; out.push(l); } else gap = true; });
  return out;
}
