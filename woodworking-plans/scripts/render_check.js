#!/usr/bin/env node
/* One command to look at a built plan: build it, open it in Chromium (Playwright), and report.
 *
 *   node scripts/render_check.js plan.js [--out dir] [--libs dir] [--pdf]
 *
 * Writes into --out (default: ./render-check): plan.html, desktop.png (whole page), viewer.png
 * (the 3D view), plate-<section>.png (each Material List exploded view), phone.png, and with --pdf,
 * plan.pdf from the page's own Printable PDF link. Prints one line per problem:
 *   page errors, NaN in drawings, balloons that overlap or leave the drawing, section views that
 *   did not render, sideways scrolling on a phone, parts that pass through each other at full
 *   explode, and PDF failures. Exit code 1 when there is a problem. Every drawn dimension is
 *   re-measured: its line against the distance it stands for, and its printed figure against its label.
 * Every angle figure must sit nearer its own corner than any other corner in its view.
 * Also prints warnings that do not fail the check: balloon leaders that cross each other (the style
 * asks that they not, but allows it now and then; fix with a part's `callout` if it reads badly).
 *
 * --libs points at a node_modules folder holding three, html2canvas and jspdf, for machines that
 * cannot reach cdn.jsdelivr.net; requests for those packages are answered from it.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { load } = require('./plan-load.js');
const X = require('./explode.js');

const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const src = args.find(a => !a.startsWith('--') && a !== opt('--out') && a !== opt('--libs'));
if (!src) { console.error('usage: render_check.js plan.js [--out dir] [--libs node_modules] [--pdf]'); process.exit(2); }
const outDir = path.resolve(opt('--out') || 'render-check');
const libs = opt('--libs') || process.env.WWP_LIBS;
fs.mkdirSync(outDir, { recursive: true });
const html = path.join(outDir, 'plan.html');
const problems = [], warnings = [];

try { execFileSync(process.execPath, [path.join(__dirname, 'build_plan.js'), src, html], { stdio: 'pipe' }); }
catch (e) { console.log(String(e.stdout || '') + String(e.stderr || '')); console.error('Build failed; fix the check first.'); process.exit(1); }
for (const c of X.collisions(load(src))) problems.push('explode: #' + c.a + ' passes through #' + c.b + ' at full explode (' + c.vol.toFixed(1) + ' cu in); change an explode vector');

let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { console.error('Playwright is not installed here; only the build and the explode check ran.'); report(); }

(async () => {
  const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
  const route = async page => {
    if (!libs) return;
    await page.route('https://cdn.jsdelivr.net/npm/**', r => {
      const u = new URL(r.request().url()).pathname.replace(/^\/npm\//, '');
      const m = u.match(/^(@?[^@/]+(?:\/[^@/]+)?)@[^/]+\/(.*)$/);
      const f = m && path.join(libs, m[1], m[2]);
      if (f && fs.existsSync(f)) r.fulfill({ path: f, contentType: 'application/javascript' }); else r.continue();
    });
  };
  const watch = (page, tag) => {
    page.on('pageerror', e => problems.push(tag + ': page error: ' + e.message));
    page.on('console', m => { if (m.type() === 'error') problems.push(tag + ': console error: ' + m.text()); if (m.type() === 'warning' && /not drawn/.test(m.text())) problems.push(tag + ': ' + m.text()); });
  };
  const ctx = await b.newContext({ acceptDownloads: true, viewport: { width: 1200, height: 900 } });
  const pg = await ctx.newPage(); watch(pg, 'desktop'); await route(pg);
  await pg.goto('file://' + html); await pg.waitForTimeout(4000);
  // the 3D view opens without callouts; turn them on so its balloons are checked too
  await pg.evaluate(() => { const b = document.getElementById('lbl'); if (b && b.getAttribute('aria-pressed') !== 'true') b.click(); });
  await pg.waitForTimeout(500);
  const audit = await pg.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('svg *')) for (const a of el.getAttributeNames()) if (/NaN|Infinity/.test(el.getAttribute(a))) { out.push('NaN in a drawing: <' + el.tagName + ' ' + a + '="' + el.getAttribute(a) + '">'); break; }
    document.querySelectorAll('figure.mlx').forEach(f => {
      const img = f.querySelector('img'), svg = f.querySelector('svg');
      if (f.hidden || !img || !img.src || img.src.length < 1000) { out.push('section view "' + f.dataset.sec + '" did not render'); return; }
      const vb = svg.viewBox.baseVal, c = [...svg.querySelectorAll('g > circle:not(.ltr)')].filter(x => +x.getAttribute('r') > 5).map(x => [+x.getAttribute('cx'), +x.getAttribute('cy'), +x.getAttribute('r')]);
      c.forEach((p, i) => {
        if (p[0] - p[2] < 0 || p[1] - p[2] < 0 || p[0] + p[2] > vb.width || p[1] + p[2] > vb.height) out.push('section view "' + f.dataset.sec + '": a balloon runs off the drawing');
        c.slice(i + 1).forEach(q => { if (Math.hypot(p[0] - q[0], p[1] - q[1]) < p[2] + q[2] - 1) out.push('section view "' + f.dataset.sec + '": two balloons overlap'); });
      });
    });
    const xs = [];
    document.querySelectorAll('figure.mlx svg').forEach(s => { if (+s.dataset.crossings) xs.push('section view "' + s.closest('figure').dataset.sec + '": ' + s.dataset.crossings + ' pair(s) of balloon leaders cross'); });
    const o3 = document.getElementById('ov'); if (o3 && +o3.dataset.crossings) xs.push('3D view: ' + o3.dataset.crossings + ' pair(s) of balloon leaders cross');
    const ov = document.getElementById('ov');
    if (ov) { const c = [...ov.querySelectorAll('g > circle:not(.ltr)')].filter(x => +x.getAttribute('r') > 5).map(x => [+x.getAttribute('cx'), +x.getAttribute('cy'), +x.getAttribute('r')]); c.forEach((p, i) => c.slice(i + 1).forEach(q => { if (Math.hypot(p[0] - q[0], p[1] - q[1]) < p[2] + q[2] - 1) out.push('3D view: two balloons overlap'); })); }
    // every drawn dimension, re-measured: the drawn line against the distance it stands for, and the
    // printed figure (whole number, raised numerator, denominator) against the label it was given and,
    // for a plain length, against the distance
    const C = window.PlanCore, K = 10, sheetOf = el => { const s = el.closest('section, figure, .detail'); const h = s && s.querySelector('h2, h3, figcaption, .ttl'); return h ? h.textContent.trim().slice(0, 60) : 'drawing'; };
    let measured = 0;
    for (const g of document.querySelectorAll('g.dim[data-len]')) {
      const len = +g.dataset.len, label = g.dataset.label, ln = g.querySelectorAll(':scope > line')[2], t = g.querySelector('text');
      if (!ln || !t) continue;
      const drawn = Math.hypot(ln.x2.baseVal.value - ln.x1.baseVal.value, ln.y2.baseVal.value - ln.y1.baseVal.value) / K;
      const pictorial = g.hasAttribute('data-pictorial');   // joint details foreshorten; their labels give true size
      if (!pictorial && Math.abs(drawn - len) > 1 / 64) out.push(sheetOf(g) + ': the ' + label + ' dimension line is drawn ' + C.fmt(drawn) + ' long but measures ' + C.fmt(len) + ' in the model');
      const fn = t.querySelector('tspan.fn'), fd = t.querySelector('tspan.fd');
      let shown = null;
      if (fn && fd) { const whole = t.firstChild && t.firstChild.nodeType === 3 ? +t.firstChild.textContent || 0 : 0; shown = whole + (+fn.textContent) / (+fd.textContent.replace('⁄', '')); }
      const claim = C.labelClaim(label);
      if (claim && shown != null && claim.lo === claim.hi && Math.abs(shown - claim.lo) > 1e-6) out.push(sheetOf(g) + ': the label ' + label + ' prints as ' + C.fmt(shown));
      if (claim && !pictorial && (len < claim.lo - 1 / 32 || len > claim.hi + 1 / 32)) out.push(sheetOf(g) + ': the dimension labelled ' + label + ' spans ' + C.fmt(len));
      measured++;
    }
    // every angle figure reads as its own corner's: nearer that corner than any other in its view
    for (const g of document.querySelectorAll('g.meas')) {
      const ts = [...g.querySelectorAll('text[data-corner]')], cs = ts.map(t => t.dataset.corner.split(',').map(Number));
      ts.forEach((t, i) => {
        // measured from where the figure is pinned: the end it is set flush from, or its middle
        const bb = t.getBBox(), an = t.getAttribute('text-anchor'), m = [an === 'start' ? bb.x : an === 'end' ? bb.x + bb.width : bb.x + bb.width / 2, bb.y + bb.height / 2], d = c => Math.hypot(c[0] - m[0], c[1] - m[1]);
        if (cs.some((c, j) => j !== i && Math.hypot(c[0] - cs[i][0], c[1] - cs[i][1]) > 1e-3 && d(c) < d(cs[i]))) out.push(sheetOf(g) + ': the ' + t.textContent + ' angle sits nearer another corner than its own');
      });
    }
    if (!measured && document.querySelector('g.dim')) xs.push('no dimensions carry data-len; the dimension audit did not run');
    return { out, warn: xs, measured };
  });
  if (audit.measured) console.log('Dimensions re-measured: ' + audit.measured);
  problems.push(...audit.out.map(a => 'desktop: ' + a));
  warnings.push(...audit.warn.map(a => 'desktop: ' + a));
  await pg.screenshot({ path: path.join(outDir, 'desktop.png'), fullPage: true });
  const v = await pg.$('#viewer'); if (v) await v.screenshot({ path: path.join(outDir, 'viewer.png') });
  for (const f of await pg.$$('figure.mlx')) { const sec = await f.getAttribute('data-sec'); await f.screenshot({ path: path.join(outDir, 'plate-' + (sec || 'all') + '.png') }); }
  if (args.includes('--pdf')) {
    try {
      const [dl] = await Promise.all([pg.waitForEvent('download', { timeout: 120000 }), pg.click('#pdf')]);
      const pdf = path.join(outDir, 'plan.pdf'); await dl.saveAs(pdf);
      const n = (fs.readFileSync(pdf, 'latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
      console.log('PDF: ' + n + ' pages, ' + Math.round(fs.statSync(pdf).size / 1024) + ' KB');
      if (!n) problems.push('pdf: the file has no pages');
    } catch (e) { problems.push('pdf: ' + e.message.split('\n')[0]); }
  }
  const ph = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 }); watch(ph, 'phone'); await route(ph);
  await ph.goto('file://' + html); await ph.waitForTimeout(3000);
  const sw = await ph.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (sw > 1) problems.push('phone: the page scrolls sideways by ' + sw + 'px at 390px wide');
  await ph.screenshot({ path: path.join(outDir, 'phone.png'), fullPage: true });
  await b.close();
  report();
})().catch(e => { problems.push('render check crashed: ' + e.message); report(); });

function report() {
  const uniq = [...new Set(problems)];
  console.log('Render check: ' + (uniq.length ? uniq.length + ' problems' : 'clean') + '. Screenshots in ' + outDir);
  uniq.forEach(p => console.log('  ' + p));
  [...new Set(warnings)].forEach(w => console.log('  warning: ' + w));
  process.exit(uniq.length ? 1 : 0);
}
