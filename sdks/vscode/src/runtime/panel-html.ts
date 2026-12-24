/** The Studio panel's page. Style and script are real files in media/, so nothing is escaped twice. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { esc } from './markdown.js';

const media = (f: string) => readFileSync(join(__dirname, '..', '..', 'media', f));
const svg = (d: string, extra = '') => `<svg viewBox="0 0 24 24" aria-hidden="true"${extra}>${d}</svg>`;
const I = {
  plus: svg('<path d="M12 5v14M5 12h14"/>'), history: svg('<path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2"/>'),
  options: svg('<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>'), close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  arrow: svg('<path d="M5 12h14M13 6l6 6-6 6"/>', ' id="arrow"'), stop: svg('<rect x="7" y="7" width="10" height="10" rx="1"/>', ' id="stopicon" hidden'),
  search: svg('<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>'), code: svg('<path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/>'), bug: svg('<path d="M12 8v5M12 16.5v.5"/><circle cx="12" cy="12" r="9"/>'), image: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 16l5-5 4 4 3-3 6 6"/>'),
};

export function panelHtml(o: { nonce: string; mode: string; modes: readonly { id: string; label: string }[] }): string {
  const logo = `data:image/png;base64,${media('icon.png').toString('base64')}`;
  const opts = o.modes.map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${o.nonce}';">
<style>${media('panel.css').toString('utf8')}</style></head><body data-mode="${esc(o.mode)}">
<header><img class="logo" src="${logo}" alt=""><span class="name">Studio</span><button id="project" title="Project: Studio searches this project's memories">All projects</button>
<span class="end"><button id="new" class="icon" title="New task" aria-label="New task">${I.plus}</button><button id="history" class="icon" title="Saved chats" aria-label="Saved chats">${I.history}</button><button id="options" class="icon" title="Options" aria-label="Options" aria-expanded="false">${I.options}</button></span></header>
<div id="notice" role="status"></div>
<section id="start"><img class="logo" src="${logo}" alt=""><h1>What would you like to do?</h1><div id="quick">
<button data-mode="investigate">${I.search} Investigate my code</button><button data-mode="cowork">${I.code} Fix or change code</button><button data-mode="fix">${I.bug} Fix until tests pass</button><button data-do="history">${I.history} Continue a chat</button><button data-mode="image">${I.image} Generate an image</button></div></section>
<div id="log" aria-live="polite" hidden></div>
<div id="composer"><button id="saveChat" class="pick" hidden>Save visible conversation to runbook</button><div id="thumbs"></div><textarea id="q" rows="2" aria-label="Message"></textarea>
<div class="row"><button id="attach" class="icon" title="Attach images (or paste, or drag them here)" aria-label="Attach images">${I.plus}</button><input type="file" id="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>
<select id="mode" aria-label="Mode" title="Mode">${opts}</select>
<span id="imgopts" hidden><select id="isize" aria-label="Image shape"><option value="1024x1024">Square</option><option value="1536x1024">Landscape</option><option value="1024x1536">Portrait</option></select> <select id="iquality" aria-label="Image quality"><option value="low">Low (cheapest)</option><option value="medium" selected>Medium</option><option value="high">High (costs most)</option></select></span>
<button id="send" class="primary" title="Send" aria-label="Send">${I.arrow}${I.stop}</button></div><div id="hint"></div></div>
<aside id="drawer" role="dialog" aria-label="Task options" hidden><div class="top"><h2>Task options</h2><button id="close" class="icon" aria-label="Close options">${I.close}</button></div>
<label class="f"><span>Mode</span><select id="mode2">${opts}</select></label>
<div class="f"><span>AI model</span><button id="model" class="pick">Auto</button></div>
<div class="f"><span>Project</span><button id="project2" class="pick">All projects</button></div>
<label class="check"><input type="checkbox" id="code" checked><span>Use workspace code<small>Lets Studio read code from this folder. Secrets are filtered out.</small></span></label>
<label class="check"><input type="checkbox" id="sel"><span>Include my selection<small>Sends the code selected in the editor.</small></span></label>
<button id="tests" class="pick">Run tests</button><button id="usage" class="pick">Usage and budget</button><button id="done" class="primary">Done</button></aside>
<script nonce="${o.nonce}">${media('panel.js').toString('utf8')}</script></body></html>`;
}
