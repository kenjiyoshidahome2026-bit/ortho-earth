// Renders title/end cards, one transparent PNG per caption, the disclaimer and scene tags into out/png/
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const T = JSON.parse(fs.readFileSync(path.join(__dirname, 'timeline.json'), 'utf8'));
(async () => {
  const out = path.join(__dirname, 'out/png'); fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  await p.goto('file://' + path.join(__dirname, 'overlays.html')); await p.waitForTimeout(1500); await p.evaluate(() => document.fonts.ready);
  const shot = async (name, html, opaque) => { await p.evaluate(h => document.getElementById('s').innerHTML = h, html);
    await p.screenshot({ path: path.join(out, name + '.png'), omitBackground: !opaque }); };
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  for (const c of T.cards) await shot(c.id, `<div class="card"><p class="eb">${esc(c.eyebrow)}</p><h1 class="h">${esc(c.title)}</h1><p class="sub">${esc(c.sub)}</p>${c.by ? `<p class="by">${esc(c.by)}</p>` : ""}</div>`, true);
  if (T.agenda) for (let k = 0; k <= T.agenda.length; k++) {
    const rows = T.agenda.map((t, i) => { const on = i + 1 === k, dim = k > 0 && !on;
      return `<div style="display:flex;align-items:center;gap:40px;padding:22px 0 22px 36px;border-left:10px solid ${on ? '#E8743B' : 'transparent'};opacity:${dim ? .32 : 1}">
        <span style="font:700 72px 'Space Grotesk',sans-serif;color:#E8743B;width:60px">${i + 1}</span>
        <span style="font:600 ${on ? 64 : 56}px 'Space Grotesk',sans-serif;color:#F4F1EA">${esc(t)}</span></div>`; }).join('');
    await shot('agenda-' + k, `<div class="card"><p class="eb">Live demo · in four parts</p><div style="display:flex;flex-direction:column;gap:8px;margin-top:12px">${rows}</div></div>`, true);
  }
  if (T.reveal) { const r = T.reveal, g = f => `<img src="file://${path.join(__dirname, f)}" style="position:absolute;left:150px;top:90px;width:900px;height:900px">`;
    const txt = `<div style="position:absolute;left:1120px;top:0;bottom:0;width:700px;display:flex;flex-direction:column;justify-content:center"><p class="eb">${esc(r.eyebrow)}</p><h1 class="h" style="font-size:120px">${esc(r.title)}</h1><p class="h" style="font-size:64px;color:#E8743B;margin:20px 0 0">= ${esc(r.formula)}</p><p class="sub">${esc(r.sub)}</p><p class="sub" style="font-size:30px;color:#8C97A6;margin-top:28px">${esc(r.note)}</p></div>`;
    await shot(r.id + '-a', `<div class="card" style="padding:0">${g('eqt-globe.png')}</div>`, true);
    await shot(r.id + '-b', `<div class="card" style="padding:0">${g('eqt-globe-healpix.png')}${txt}</div>`, true); }
  for (let i = 0; i < T.captions.length; i++) await shot('cap' + String(i + 1).padStart(2, '0'), `<div class="cap">${esc(T.captions[i][2])}</div>`);
  await shot('wm', `<div class="wm"><svg viewBox="0 0 100 100" fill="none" stroke="#fff" stroke-width="6"><ellipse cx="50" cy="50" rx="45" ry="45"/><ellipse cx="50" cy="50" rx="25" ry="45"/><path d="M11 28H88M11 72H88M50 5V95M5 50H95"/></svg>ortho-earth.com</div>`);
  await shot('disc', `<div class="disc">${esc(T.disclaimer)}</div>`);
  for (const s of T.scenes.filter(s => s.tag)) await shot('tag-' + s.id, `<div class="tag"><b>${esc(s.tag[0])}</b> ${esc(s.tag[1])}</div>`);
  await b.close();
})();
