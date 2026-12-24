/* The app's own approval windows. Local file: the website can't open, read or click these. */
(async () => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const { view, data } = await window.local.get();
  const yes = $('yes'), main = $('main');
  $('no').onclick = () => window.local.done(null);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.local.done(null); });

  if (view === 'approve') {
    $('title').textContent = 'Let Studio change files and run your tests?';
    $('lead').textContent = data.folder + '\n\nFor this task only, Studio saves its changes to your files and runs the command below up to 6 times, on this computer with your permissions. The tests will run code you haven\'t reviewed yet. You can undo all the changes afterwards.';
    const label = el('label', 'cmd', 'Test command'), input = el('input'); input.type = 'text'; input.value = data.command; input.maxLength = 500; input.placeholder = 'For example: npm test'; label.appendChild(input); main.appendChild(label);
    const paint = () => { yes.disabled = !input.value.trim(); }; input.oninput = paint; paint();
    yes.textContent = 'Allow for this task'; yes.onclick = () => window.local.done(input.value.trim());
    (input.value ? $('no') : input).focus();
    return;
  }

  $('title').textContent = 'Review Studio\'s changes';
  $('lead').textContent = data.folder + '\nNothing is saved until you choose Apply.';
  const boxes = [];
  const paint = () => { const n = boxes.filter((b) => b.checked).length; yes.disabled = n === 0; yes.textContent = n === 0 ? 'Apply' : 'Apply ' + n + (n === 1 ? ' file' : ' files'); $('count').textContent = n + ' of ' + boxes.length + ' selected'; };
  data.files.forEach((f, i) => {
    const d = el('details'); d.open = i < 5;
    const s = el('summary'), box = el('input'); box.type = 'checkbox'; box.checked = true; box.value = f.path; box.setAttribute('aria-label', 'Apply ' + f.path); box.onclick = (e) => e.stopPropagation(); box.onchange = paint; boxes.push(box);
    s.append(box, el('b', '', f.path), el('span', '', f.isNew ? 'new file, ' + f.added + ' lines' : '+' + f.added + ' −' + f.removed));
    const diff = el('div', 'diff');
    for (const l of f.lines) {
      const row = el('div', l.t === '+' ? 'add' : l.t === '-' ? 'del' : l.t === '…' ? 'gap' : '');
      if (l.t === '…') row.textContent = '…'; else row.append(el('span', 'n', String(l.t === '-' ? l.a : l.b)), document.createTextNode(l.t + ' ' + l.s));
      diff.appendChild(row);
    }
    d.append(s, diff); main.appendChild(d);
  });
  paint(); yes.onclick = () => window.local.done(boxes.filter((b) => b.checked).map((b) => b.value));
  $('no').focus();
})();
