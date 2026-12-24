/**
 * Answer text → safe HTML for the Studio panel: headings, lists, tables,
 * quotes, links. Everything is escaped first and only our own tags are added,
 * so HTML in an answer is shown as text. Images are never loaded. Pure.
 */
export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Take `code` spans out of the text: a run of backticks closes at the next run of the same length. Linear. */
function takeCode(raw: string, codes: string[]): string {
  const runs = [...raw.matchAll(/`+/g)].map((m) => ({ at: m.index!, len: m[0].length }));
  const byLen = new Map<number, number[]>();
  runs.forEach((r, i) => { const l = byLen.get(r.len); if (l) l.push(i); else byLen.set(r.len, [i]); });
  let out = '', pos = 0;
  for (let i = 0; i < runs.length; i++) {
    const same = byLen.get(runs[i].len)!;
    while (same.length && same[0] <= i) same.shift();
    if (!same.length) continue;
    const close = same[0];
    const from = runs[i].at + runs[i].len;
    out += raw.slice(pos, runs[i].at) + `\u0000${codes.push(`<code>${esc(raw.slice(from, runs[close].at).trim())}</code>`) - 1}\u0000`;
    pos = runs[close].at + runs[close].len;
    i = close;
  }
  return out + raw.slice(pos);
}

export function inline(raw: string): string {
  const codes: string[] = [];
  // Code spans first, so nothing inside them is formatted.
  let s = takeCode(raw.replace(/\u0000/g, ''), codes);
  s = esc(s)
    .replace(/!?\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t: string, u: string) => `<a href="${u}">${t}</a>`)
    .replace(/\*\*([^\s*](?:[^\n]*?[^\s*])?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])/g, '$1<em>$2</em>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => codes[Number(i)] ?? '');
}

const ITEM = /^(\s*)([-*+]|\d{1,4}[.)])\s+(.*)$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const width = (s: string) => /^\s*/.exec(s)![0].replace(/\t/g, '    ').length;
const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
const isTable = (lines: string[], i: number) => lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && lines[i + 1].includes('|') && DIVIDER.test(lines[i + 1]);

export function markdown(text: string, depth = 0): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let html = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const h = HEADING.exec(line);
    if (h) { const n = Math.min(6, h[1].length + 1); html += `<h${n}>${inline(h[2])}</h${n}>`; i++; continue; }
    if (RULE.test(line)) { html += '<hr>'; i++; continue; }
    if (isTable(lines, i)) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      html += `<div class="tbl"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_, k) => `<td>${inline(r[k] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const q: string[] = [];
      for (; i < lines.length && /^\s{0,3}>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
      html += `<blockquote>${depth < 6 ? markdown(q.join('\n'), depth + 1) : inline(q.join(' '))}</blockquote>`;
      continue;
    }
    const first = ITEM.exec(line);
    if (first && depth < 8) {
      const base = width(line);
      const ordered = /\d/.test(first[2]);
      let items = '';
      while (i < lines.length) {
        const m = ITEM.exec(lines[i]);
        if (!m || width(lines[i]) > base + 1 || width(lines[i]) < base || /\d/.test(m[2]) !== ordered) break;
        const inner = base + m[2].length + 1;
        const child: string[] = [];
        for (i++; i < lines.length; i++) {
          if (!lines[i].trim()) { const next = lines.slice(i + 1).find((l) => l.trim()); if (next && width(next) > base + 1) { child.push(''); continue; } break; }
          if (width(lines[i]) <= base + 1 && (ITEM.test(lines[i]) || HEADING.test(lines[i]) || !lines[i - 1].trim())) break;
          child.push(lines[i].slice(Math.min(width(lines[i]), inner)));
        }
        const task = /^\[([ xX])\]\s+/.exec(m[3]);
        const body = (task ? (task[1] === ' ' ? '☐ ' : '☑ ') : '') + inline(task ? m[3].slice(task[0].length) : m[3]);
        items += `<li${task ? ' class="task"' : ''}>${body}${child.some((c) => c.trim()) ? markdown(child.join('\n'), depth + 1) : ''}</li>`;
        // Blank lines between items of the same list.
        let j = i; while (j < lines.length && !lines[j].trim()) j++;
        const next = j < lines.length ? ITEM.exec(lines[j]) : null;
        if (next && width(lines[j]) >= base && width(lines[j]) <= base + 1 && /\d/.test(next[2]) === ordered) i = j;
      }
      const start = ordered ? parseInt(first[2], 10) : 1;
      html += ordered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>${items}</ol>` : `<ul>${items}</ul>`;
      continue;
    }
    const p: string[] = [line];
    for (i++; i < lines.length && lines[i].trim() && !HEADING.test(lines[i]) && !RULE.test(lines[i]) && !ITEM.test(lines[i]) && !/^\s{0,3}>/.test(lines[i]) && !isTable(lines, i); i++) p.push(lines[i]);
    html += `<p>${inline(p.join('\n')).replace(/\n/g, '<br>')}</p>`;
  }
  return html;
}
