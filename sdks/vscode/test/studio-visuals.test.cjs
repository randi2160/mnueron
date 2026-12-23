// SVG answers render as the picture (sanitized, via <img>) in the Studio panel.
const Module = require('module'); const assert = require('assert/strict'); const path = require('path');
const dist = path.resolve(process.argv[2] || './dist');
const vscode = { EventEmitter: class { constructor(){ this.event = () => ({ dispose(){} }); } fire(){} dispose(){} }, window: { createOutputChannel: () => ({ appendLine(){}, append(){}, clear(){}, show(){} }) }, workspace: {}, Uri: {} };
const load = Module._load; Module._load = function (r, ...a) { return r === 'vscode' ? vscode : load.call(this, r, ...a); };
const { renderAnswer } = require(dist + '/studio.js');
const html = renderAnswer('Here:\n\n```svg\n<svg viewBox="0 0 10 10" onload="alert(1)"><script>alert(2)</script><circle r="4"/></svg>\n```\nand\n```ts\nconst a = 1;\n```');
const m = /<img class="pv" alt="SVG image" src="data:image\/svg\+xml;base64,([^"]+)">/.exec(html);
assert.ok(m, 'svg shown as an image');
const svg = Buffer.from(m[1], 'base64').toString();
assert.ok(!svg.includes('onload') && !svg.includes('<script') && svg.includes('<circle'), 'sanitized');
assert.ok(html.includes('data-act="toggle"'), 'Code toggle');
assert.ok(/&lt;script&gt;alert\(2\)/.test(html), 'source kept (escaped) for the Code view');
assert.ok(html.includes('data-act="apply"'), 'ordinary code blocks unchanged');
console.log('visual answers: ok');
