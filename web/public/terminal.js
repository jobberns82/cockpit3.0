// De pagina Terminal: een terminal in de browser naar de server zelf (SSH). De verbinding loopt via de hub naar het terminal-onderdeel.
'use strict';
const $ = (id) => document.getElementById(id);
const term = new XTerm.Terminal({ cursorBlink: true, fontSize: 13, scrollback: 5000, fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace', theme: { background: '#0c121b', foreground: '#d6deea' } });
const fit = new XTerm.FitAddon();
term.loadAddon(fit);
term.open($('doos'));
let ws = null;
const stuur = (o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
term.onData((d) => stuur({ t: 'i', d }));
term.onResize(({ cols, rows }) => stuur({ t: 'r', c: cols, r: rows }));
new ResizeObserver(() => { try { fit.fit(); } catch { /* nog niet zichtbaar */ } }).observe($('doos'));

function verbind() {
  if (ws) { const oud = ws; ws = null; oud.close(); }
  term.reset();
  $('opnieuw').hidden = true; $('toestand').textContent = 'Verbinden…';
  const s = ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/terminal`);
  s.binaryType = 'arraybuffer';
  let open = false;
  s.onopen = () => { open = true; $('toestand').textContent = 'Verbonden'; fit.fit(); stuur({ t: 'r', c: term.cols, r: term.rows }); term.focus(); };
  s.onmessage = (m) => term.write(new Uint8Array(m.data));
  s.onclose = () => {
    if (ws !== s) return;
    ws = null;
    $('toestand').textContent = open ? 'Verbinding verbroken' : 'Kon geen verbinding maken';
    $('opnieuw').hidden = false;
    if (!open) fetch('/api/meldingen').catch(() => {});     // is de sessie verlopen, dan stuurt de menubalk je naar het inlogscherm
  };
}
$('opnieuw').addEventListener('click', verbind);
fit.fit();
verbind();
