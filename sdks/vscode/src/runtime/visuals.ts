/**
 * Visual answers in the Studio panel: SVG shown as the picture (through
 * <img>, which never runs scripts or loads external resources), sanitized
 * first as defence in depth. Mirrors lib/studio/artifacts.ts on the server. Pure.
 */
export function sanitizeSvg(svg: string): string | null {
  let s = svg.trim().replace(/^<\?xml[^>]*>\s*/i, "").replace(/<!DOCTYPE[^>]*>\s*/i, "");
  if (!/^<svg[\s>]/i.test(s)) return null;
  s = s
    .replace(/<script[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script[^>]*\/>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, "")
    .replace(/<(iframe|embed|object|use)\b[^>]*(?:\/>|>[\s\S]*?<\/\1\s*>)/gi, (m) => (/^<use\b/i.test(m) && /href\s*=\s*["']#/i.test(m) ? m : ""))
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+(?:xlink:)?href\s*=\s*("|')(?!#|data:image\/(?:png|jpe?g|gif|webp);base64,)[^"']*\1/gi, "")
    .replace(/url\(\s*(['"]?)(?!#)[^)]*\1\s*\)/gi, "none")
    .replace(/@import[^;]+;/gi, "");
  if (!/\sxmlns=/.test(s.slice(0, 300))) s = s.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return s;
}

export function svgDataUrl(svg: string): string | null {
  const clean = sanitizeSvg(svg);
  return clean ? `data:image/svg+xml;base64,${Buffer.from(clean, 'utf8').toString('base64')}` : null;
}

export function isSvgBlock(lang: string, code: string, file?: string): boolean {
  const l = lang.toLowerCase();
  const head = code.trimStart().slice(0, 200).toLowerCase();
  return l === 'svg' || (file ?? '').toLowerCase().endsWith('.svg') || ((l === 'xml' || l === '') && (head.startsWith('<svg') || (head.startsWith('<?xml') && /<svg[\s>]/i.test(code))));
}
