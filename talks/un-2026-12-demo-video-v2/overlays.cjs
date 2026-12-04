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
  T.captions.forEach((c, i) => 0);
  for (let i = 0; i < T.captions.length; i++) await shot('cap' + String(i + 1).padStart(2, '0'), `<div class="cap">${esc(T.captions[i][2])}</div>`);
  await shot('wm', `<div class="wm"><svg viewBox="0 0 100 100" fill="none" stroke="#fff" stroke-width="6"><ellipse cx="50" cy="50" rx="45" ry="45"/><ellipse cx="50" cy="50" rx="25" ry="45"/><path d="M11 28H88M11 72H88M50 5V95M5 50H95"/></svg>ortho-earth.com</div>`);
  await shot('disc', `<div class="disc">${esc(T.disclaimer)}</div>`);
  for (const s of T.scenes.filter(s => s.tag)) await shot('tag-' + s.id, `<div class="tag"><b>${esc(s.tag[0])}</b> ${esc(s.tag[1])}</div>`);
  await b.close();
})();
