/* Studio panel. Plain script, inlined with a nonce by studio.ts. Never holds the API token. */
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const log = $('log'), q = $('q'), send = $('send'), modeSel = $('mode'), modeOpt = $('mode2'), start = $('start'), drawer = $('drawer');
  const post = (type, extra) => vscode.postMessage(Object.assign({ type }, extra));
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  // Rebuild only the elements emitted by renderAnswer. Never adopt nodes or
  // arbitrary attributes from a message into the live webview.
  const answerTags = new Set('p br hr strong em del code pre blockquote h1 h2 h3 h4 h5 h6 ol ul li table thead tbody tr th td a div span button img'.split(' '));
  function renderRichAnswer(target, html) {
    const parsed = new DOMParser().parseFromString(String(html ?? ''), 'text/html');
    function copy(node, depth) {
      if (node.nodeType === 3 || depth > 64) return document.createTextNode(node.textContent);
      const tag = node.localName;
      if (!answerTags.has(tag)) return document.createTextNode('');
      const out = document.createElement(tag);
      for (const cls of node.classList) {
        if (['code', 'bar', 'art', 'pv', 'task', 'tbl'].includes(cls)) out.classList.add(cls);
      }
      if (tag === 'a' && /^https?:\/\//i.test(node.getAttribute('href') || '')) {
        out.href = node.getAttribute('href');
        out.rel = 'noopener noreferrer';
      }
      if (tag === 'img' && /^data:image\/svg\+xml;base64,[a-z0-9+/]+=*$/i.test(node.getAttribute('src') || '')) {
        out.src = node.getAttribute('src');
        out.alt = 'SVG image';
      }
      if (tag === 'button' && ['apply','insert','copy','toggle'].includes(node.dataset.act)) {
        out.dataset.act = node.dataset.act;
        out.title = node.title;
      }
      if (tag === 'pre' && node.style.display === 'none') out.style.display = 'none';
      if (tag === 'ol') out.start = node.start;
      for (const child of node.childNodes) out.append(copy(child, depth + 1));
      return out;
    }
    target.replaceChildren(...Array.from(parsed.body.childNodes, n => copy(n, 0)));
  }

  let busy = false, pending = [], waiting = null, live = null, steps = null, transcript = [];
  $('saveChat').onclick = () => post('saveRunbook', { text: transcript.map((m) => m.role + ':\n' + m.text).join('\n\n') });

  const PLACEHOLDER = { chat: 'Ask, plan or build anything…', ask: 'What do you want to understand?', plan: 'What should we plan?', build: 'Describe the change to build…', debug: "What's going wrong?", refactor: 'What should be cleaner?', review: 'What should I review?', test: 'What needs tests?', investigate: 'What should I find out in this project?', cowork: 'What should I fix, change or translate?', fix: 'What should work when I finish? For example: fix the failing tests', image: 'Describe the image…' };
  const HINT = {
    fix: 'Asks once, then changes files, runs your tests and corrects itself, up to 6 runs. You can undo it all. Files it opens go to the AI model, with secrets masked.',
    cowork: 'Works across this project and shows you every change before it is made. Files it opens go to the AI model, with secrets masked.',
    investigate: 'Looks through this project by itself and changes nothing. Files it opens go to the AI model, with secrets masked.', image: 'Made with your own OpenAI key, and OpenAI bills you. Only this description is sent.' };

  // Follow new text only when the reader is already at the bottom.
  const nearEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const add = (node, force) => { const stick = force || nearEnd(); start.hidden = true; log.hidden = false; log.appendChild(node); if (stick) log.scrollTop = log.scrollHeight; return node; };
  const grow = () => { q.style.height = 'auto'; q.style.height = Math.min(q.scrollHeight, window.innerHeight * 0.4) + 'px'; };

  function paintMode(mode) {
    modeSel.value = mode; modeOpt.value = mode;
    q.placeholder = PLACEHOLDER[mode] || PLACEHOLDER.chat;
    $('hint').textContent = HINT[mode] || '';
    $('imgopts').hidden = mode !== 'image';
  }
  const setMode = (mode) => { paintMode(mode); post('mode', { mode }); };
  modeSel.onchange = () => setMode(modeSel.value);
  modeOpt.onchange = () => setMode(modeOpt.value);

  function go() {
    if (busy) { post('stop'); return; }
    const text = q.value.trim();
    if (!text) return;
    post('send', { text, withSelection: $('sel').checked, useCode: $('code').checked, images: pending, size: $('isize').value, quality: $('iquality').value });
    q.value = ''; pending = []; drawThumbs(); grow();
  }
  send.onclick = go;
  q.addEventListener('input', grow);
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busy) go(); } });

  const toggleDrawer = (open) => { drawer.hidden = !open; $('options').setAttribute('aria-expanded', String(open)); (open ? modeOpt : $('options')).focus(); };
  $('options').onclick = () => toggleDrawer(drawer.hidden);
  $('close').onclick = () => toggleDrawer(false);
  $('done').onclick = () => toggleDrawer(false);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !drawer.hidden) toggleDrawer(false); });
  $('new').onclick = () => { post('new'); q.focus(); };
  for (const [id, type] of [['history', 'history'], ['project', 'project'], ['project2', 'project'], ['model', 'model'], ['tests', 'runTests'], ['usage', 'usage']]) $(id).onclick = () => post(type);
  $('quick').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.do) post(b.dataset.do); else { setMode(b.dataset.mode); q.focus(); } });

  // Images: paste, drag or Attach. Resized here (longest side 1600 px) so requests stay small.
  function drawThumbs() {
    $('thumbs').textContent = '';
    pending.forEach((p, i) => {
      const w = el('div'), im = el('img'), x = el('button', '', '×');
      im.src = 'data:' + p.mime + ';base64,' + p.data; im.alt = 'Attached image'; x.title = 'Remove';
      x.onclick = () => { pending.splice(i, 1); drawThumbs(); };
      w.append(im, x); $('thumbs').appendChild(w);
    });
  }
  function addFile(file) {
    if (!file || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return;
    const r = new FileReader();
    r.onload = () => {
      const img = new Image();
      img.onload = () => {
        if (pending.length >= 4) return;
        const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        pending.push({ mime: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.85).split(',')[1] });
        drawThumbs();
      };
      img.src = r.result;
    };
    r.readAsDataURL(file);
  }
  $('attach').onclick = () => $('file').click();
  $('file').onchange = (e) => { for (const f of e.target.files) addFile(f); e.target.value = ''; };
  q.addEventListener('paste', (e) => { for (const it of e.clipboardData.items) if (it.kind === 'file') { addFile(it.getAsFile()); e.preventDefault(); } });
  document.body.addEventListener('dragover', (e) => e.preventDefault());
  document.body.addEventListener('drop', (e) => { e.preventDefault(); for (const f of e.dataTransfer.files) addFile(f); });

  log.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'signin') return post('signin');
    if (act === 'saveImage') return post('saveImage', { id: b.dataset.id });
    const box = b.closest('.code');
    if (act === 'toggle') { const pre = box.querySelector('pre'), img = box.querySelector('img'), code = pre.style.display === 'none'; pre.style.display = code ? '' : 'none'; img.style.display = code ? 'none' : ''; b.textContent = code ? 'Image' : 'Code'; return; }
    if (act === 'copy') { const t = b.textContent; b.textContent = 'Copied'; setTimeout(() => { b.textContent = t; }, 1200); }
    post(act, { code: box.querySelector('code').textContent });
  });

  function notesBlock(notes) {
    const d = el('details', 'notes'); d.appendChild(el('summary', '', 'Notes used (' + notes.length + ')'));
    for (const n of notes) { const r = el('div'); r.append(el('b', '', '[' + n.n + '] ' + n.kind + (n.date ? ' · ' + n.date : '') + ' · ' + String(n.source).replace(/^memory:/, '')), el('div', '', n.preview)); if (typeof n.url === 'string' && n.url.startsWith('https://')) { const a = el('a', '', 'Open chat'); a.href = n.url; r.appendChild(a); } d.appendChild(r); }
    return d;
  }
  const clearLive = () => { if (waiting) waiting.remove(); if (live) live.remove(); waiting = live = null; };

  const on = {
    state(m) { $('project').textContent = $('project2').textContent = m.project; $('model').textContent = m.model; $('notice').textContent = m.notice; if (m.notice && m.signIn) { const b = el('button', 'primary', 'Sign in'); b.onclick = () => post('signin'); b.style.marginLeft = '8px'; $('notice').appendChild(b); } paintMode(m.mode); },
    mode(m) { paintMode(m.mode); q.focus(); },
    user(m) {
      transcript.push({ role: 'User', text: m.text }); $('saveChat').hidden = false;
      const d = el('div', 'u', m.text), bits = [];
      if (m.mode && m.mode !== 'chat') bits.push(m.mode);
      if (m.withSelection) bits.push('with selection');
      if (m.images) bits.push(m.images + (m.images === 1 ? ' image' : ' images'));
      if (m.files && m.files.length) bits.push('code: ' + m.files.join(', '));
      if (bits.length) d.appendChild(el('div', 'meta', bits.join(' · ')));
      add(d, true);
    },
    assistant(m) {
      clearLive();
      const d = el('div', 'a'); renderRichAnswer(d, m.html);
      if (m.text) {
        transcript.push({ role: 'Assistant', text: m.text }); $('saveChat').hidden = false;
        const b = el('button', 'copyall', 'Copy answer'); b.onclick = () => { post('copy', { code: m.text }); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy answer'; }, 1200); }; d.appendChild(b);
        const save = el('button', 'copyall', 'Save answer to runbook'); save.onclick = () => post('saveRunbook', { text: m.text }); d.appendChild(save);
        const keep = el('button', 'copyall', 'Save answer to memory'); keep.onclick = () => post('saveMemory', { text: m.text }); d.appendChild(keep);
      }
      if (m.remember) {
        const box = el('div', 'remember'), yes = el('button', 'primary', 'Save to memory'), no = el('button', 'copyall', 'Dismiss');
        box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Suggested memory');
        yes.onclick = () => post('saveMemory', { text: m.remember }); no.onclick = () => box.remove();
        box.append(el('b', '', 'Worth remembering?'), el('div', '', m.remember), yes, no); d.appendChild(box);
      }
      if (m.meta) d.appendChild(el('div', 'meta', m.meta));
      if (m.steps && m.steps.length) { const s = el('details', 'notes'); s.appendChild(el('summary', '', 'What it looked at (' + m.steps.length + ')')); for (const x of m.steps) s.appendChild(el('div', '', x)); d.appendChild(s); }
      if (Array.isArray(m.notes) && m.notes.length) d.appendChild(notesBlock(m.notes));
      if (steps) { steps.remove(); steps = null; }
      add(d);
    },
    activity(m) { if (!steps) steps = add(el('div', 'steps')); const stick = nearEnd(); steps.appendChild(el('div', '', m.text)); if (waiting) log.appendChild(waiting); if (stick) log.scrollTop = log.scrollHeight; },
    progress(m) { if (waiting) waiting.textContent = m.text; },
    live(m) { if (live && live.dataset.html) return; if (!live) { clearLive(); live = add(el('div', 'a')); live.style.whiteSpace = 'pre-wrap'; } const stick = nearEnd(); live.textContent += m.text; if (stick) log.scrollTop = log.scrollHeight; },
    liveHtml(m) { if (!live) return; const stick = nearEnd(); live.dataset.html = '1'; live.style.whiteSpace = ''; renderRichAnswer(live, m.html); if (stick) log.scrollTop = log.scrollHeight; },
    image(m) {
      const d = el('div', 'a'), box = el('div', 'code art'), bar = el('div', 'bar'), b = el('button', '', 'Save…'), im = el('img', 'pv');
      b.dataset.act = 'saveImage'; b.dataset.id = m.id; im.alt = m.alt; im.src = m.src;
      bar.append(el('span', '', 'Image · not saved in this chat'), b); box.append(bar, im); d.append(box, el('div', 'meta', m.meta)); add(d);
    },
    error(m) { const d = el('div', 'err', m.text); d.setAttribute('role', 'alert'); if (m.signIn) { const b = el('button', 'primary', 'Sign in'); b.dataset.act = 'signin'; b.style.marginLeft = '8px'; d.appendChild(b); } add(d, true); },
    busy(m) {
      busy = m.on;
      send.title = m.on ? 'Stop' : 'Send'; send.setAttribute('aria-label', send.title);
      $('arrow').toggleAttribute('hidden', m.on); $('stopicon').toggleAttribute('hidden', !m.on);
      if (m.on) { clearLive(); waiting = add(el('div', 'wait', 'Searching memory…'), true); } else { clearLive(); steps = null; }
    },
    clear() { log.textContent = ''; transcript = []; $('saveChat').hidden = true; steps = null; clearLive(); log.hidden = true; start.hidden = false; },
    changes(m) {
      const d = el('div', 'meta');
      if (m.files.length) { const b = el('button', 'primary', 'Review ' + m.files.length + ' file change' + (m.files.length === 1 ? '' : 's') + ': ' + m.files.slice(0, 3).join(', ') + (m.files.length > 3 ? '…' : '')); b.onclick = () => post('reviewChanges'); d.appendChild(b); }
      if (m.rejected.length) d.appendChild(el('div', '', 'Not applied: ' + m.rejected.map((x) => x.path + ' (' + x.reason + ')').join(', ')));
      add(d);
    },
    applied(m) {
      const d = el('div', 'meta', 'Applied to ' + m.files.length + (m.files.length === 1 ? ' file' : ' files') + ', not saved yet. '), b = el('button', 'pick', 'Undo');
      b.onclick = () => post('undoChanges'); d.appendChild(b); add(d);
    },
    tested(m) {
      const d = el('div', 'code'), bar = el('div', 'bar'), body = el('div', 'tested', (m.ok ? '✓ ' : '✗ ') + m.text);
      body.dataset.ok = String(m.ok);
      bar.appendChild(el('span', '', m.files.length ? 'Saved changes to ' + m.files.length + (m.files.length === 1 ? ' file' : ' files') : 'No files changed'));
      if (m.files.length) for (const [t, type] of [['View changes', 'viewChanges'], ['Undo', 'undoChanges']]) { const b = el('button', '', t); b.onclick = () => post(type); bar.appendChild(b); }
      d.append(bar, body);
      if (m.tests.length) d.appendChild(el('div', 'tested', 'It also changed tests, so check these: ' + m.tests.join(', ')));
      add(d, true);
    },
    undone(m) { add(el('div', 'meta', 'Undid ' + m.count + (m.count === 1 ? ' file.' : ' files.') + (m.kept.length ? ' Left alone because they changed since: ' + m.kept.join(', ') + '.' : ''))); },
  };
  window.addEventListener('message', (ev) => { const m = ev.data; if (m && Object.prototype.hasOwnProperty.call(on, m.type)) on[m.type](m); });
  paintMode(document.body.dataset.mode || 'chat');
  post('ready');
})();
