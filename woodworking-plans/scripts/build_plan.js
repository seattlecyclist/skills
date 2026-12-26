#!/usr/bin/env node
/* Validate, check, review and build a plan page.
 *
 *   node build_plan.js plan.js --check              validate + model check, print the report
 *   node build_plan.js plan.js --validate           schema validation only
 *   node build_plan.js plan.js --review             review worksheet for the current rev's changes
 *        [--base old-plan.js] [--change C1] [--json] adds what moved since the base plan
 *   node build_plan.js plan.js out.html             full HTML document
 *   node build_plan.js plan.js out.html --artifact  page body only, for the Artifact tool
 *   node build_plan.js plan.js out.html --force     build even when the check has errors
 *
 * plan.js exports build(PARAMS, J) (J = scripts/joints.js) or the plan object; plan.json works too.
 * Exit code 1 when validation or the model check reports errors (unless --force).
 */
const fs = require('fs');
const path = require('path');
const core = require('./plan-core.js');
const { load } = require('./plan-load.js');
const { validate } = require('./validate.js');

const args = process.argv.slice(2);
const flags = new Set(args.filter(a => a.startsWith('--')));
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const valued = new Set([opt('--base'), opt('--change')].filter(Boolean));
const [src, out] = args.filter(a => !a.startsWith('--') && !valued.has(a));
if (!src) { console.error('usage: build_plan.js plan.js [out.html] [--check|--validate|--review [--base old.js] [--change id] [--json]] [--artifact] [--force]'); process.exit(2); }

const plan = load(src);
const V = validate(plan);
const vErr = V.filter(v => v.level === 'error');
const printV = () => { if (!V.length) console.log('Validation: ok'); else { console.log('Validation:'); V.forEach(v => console.log('  ' + (v.level === 'error' ? 'ERROR' : 'warn ') + ' ' + v.at + ': ' + v.msg)); } };
if (flags.has('--validate')) { printV(); process.exit(vErr.length ? 1 : 0); }
if (vErr.length && !flags.has('--force')) { printV(); console.error(vErr.length + ' validation errors: fix them first (the model check needs a well-formed plan).'); process.exit(1); }

const R = core.check(plan);
if (flags.has('--review')) { review(); process.exit(0); }

printV();
const line = (tag, m) => console.log(tag + ' ' + m.msg + (m.parts && m.parts.length ? '  [' + m.parts.join(', ') + ']' : ''));
console.log('Model check: ' + (plan.meta && plan.meta.title || src));
R.errors.forEach(e => line('  ERROR', e));
R.warnings.forEach(w => line('  CHECK', w));
R.passes.forEach(p => line('  pass ', p));
const o = R.stats.overall; if (o) console.log('  overall ' + o.map(v => core.fmt(v)).join(' x ') + ' (W x D x H)');
for (const l of R.stats.lumber || []) console.log('  lumber ' + core.fmt(l.t) + ' ' + l.material + ': ' + l.bf.toFixed(1) + ' bd ft net');
console.log(R.errors.length + ' errors, ' + R.warnings.length + ' checks to review');

if (flags.has('--check') || !out) process.exit(R.errors.length ? 1 : 0);
if (R.errors.length && !flags.has('--force')) { console.error('Not building: fix the errors above, or pass --force to build a draft that shows them.'); process.exit(1); }

const dir = path.join(__dirname, '..', 'assets');
let html = fs.readFileSync(path.join(dir, 'plan-template.html'), 'utf8');
const coreSrc = fs.readFileSync(path.join(__dirname, 'plan-core.js'), 'utf8');
const title = (plan.meta && plan.meta.title || 'Project plan').replace(/</g, '');
// JSON inside <script>: escape the sequences that could end the script element
const json = JSON.stringify(plan).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
html = html.replace('__TITLE__', () => title).replace('/*__PLAN__*/null', () => json).replace('/*__CORE__*/', () => coreSrc.replace(/<\/script/gi, '<\\/script'));
if (flags.has('--artifact')) html = html.replace('<!--BODY-->\n', '');
else {
  const [head, body] = html.split('<!--BODY-->');
  html = '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n' + head + '</head>\n<body>' + body + '</body>\n</html>\n';
}
fs.writeFileSync(out, html);
console.log('Wrote ' + out + ' (' + Math.round(html.length / 1024) + ' KB)');

// ---------- review worksheet ----------
// For each change: the parts it touches, the parts those mate with, what moved since the base
// plan, the paperwork that names them, the mechanical checks on them, and a record skeleton with
// one line per joint, bore group and paperwork item. The reviewer fills in evidence and results.
function review() {
  const M = R.model, F = v => core.fmt(v), byId = M.byId;
  const nm = id => '#' + id + ' ' + (byId[id] ? byId[id].name : '?');
  const meta = plan.meta || {};
  const want = opt('--change');
  const revs = plan.revisions || [];
  const changes = want ? revs.flatMap(r => (r.changes || []).map(c => Object.assign({ rev: r.rev }, c))).filter(c => c.id === want)
    : ((revs.find(r => r.rev === meta.rev) || revs[revs.length - 1] || {}).changes || []).map(c => Object.assign({ rev: meta.rev }, c));
  const joints = plan.joints || [];
  const bores = plan.bores || [];
  const steps = plan.steps || [];
  const chips = s => [...String(s || '').matchAll(/\{#([^}]+)\}/g)].map(m => m[1]);
  const diff = baseDiff();
  const res = [];
  for (const c of changes.length ? changes : [{ id: 'A1', rev: meta.rev, summary: 'Whole design (no revisions yet)', parts: M.parts.map(p => p.id) }]) {
    const touch = (c.parts || []).map(String);
    if (diff) for (const d of diff.parts) if (!touch.includes(d.id) && byId[d.id]) d.unlisted = true;
    const mates = new Map();
    for (const j of joints) if (j.parts.some(id => touch.includes(String(id)))) for (const id of j.parts.map(String)) if (!touch.includes(id)) mates.set(id, (mates.get(id) || []).concat(j.id));
    for (const k of R.contacts) for (const [a, b] of [[k.a, k.b], [k.b, k.a]]) if (touch.includes(a) && !touch.includes(b) && !mates.has(b)) mates.set(b, ['contact']);
    const scope = new Set(touch.concat([...mates.keys()]));
    const js = joints.filter(j => j.parts.some(id => touch.includes(String(id))));
    const bs = bores.filter(b => js.some(j => j.id === b.joint));
    const paper = [];
    steps.forEach((s, i) => { const ids = (s.parts || []).map(String).concat(chips(s.text)); const hit = ids.filter(id => scope.has(id)); if (hit.length) paper.push({ kind: 'step', ref: 'step ' + (i + 1) + ' "' + s.title + '"', ids: [...new Set(hit)] }); });
    (plan.hardware || []).forEach(h => { const ids = [h.part].filter(Boolean).map(String).concat(chips(h.note)); if (ids.some(id => scope.has(id))) paper.push({ kind: 'hardware', ref: 'hardware "' + h.item + '"', ids }); });
    if (bs.length || js.some(j => j.fasteners)) paper.push({ kind: 'hardware', ref: 'hardware list: sizes and counts of the fasteners in ' + js.filter(j => j.fasteners).map(j => j.id).join(', '), ids: [] });
    (plan.details || []).forEach(d => { const ids = (d.items || []).flatMap(it => [it.part, it.callout && it.callout[2]]).filter(Boolean).map(String); const hit = ids.filter(id => scope.has(id)); if (hit.length) paper.push({ kind: 'detail', ref: 'detail "' + d.title + '"', ids: [...new Set(hit)] }); });
    for (const g of core.layouts(M, plan)) { const ids = [...new Set(g.pieces.map(p => String(p.id)))]; if (ids.some(id => touch.includes(id))) paper.push({ kind: 'cutting', ref: 'cutting diagram ' + F(g.t) + ' ' + g.material, ids }); }
    if (touch.some(id => chips((meta.intro || []).join(' ')).includes(id)) || /\d/.test((meta.intro || []).join(' '))) paper.push({ kind: 'intro', ref: 'intro text (has numbers: re-read it)', ids: [] });
    const notes = M.parts.filter(p => scope.has(p.id) && p.note).map(p => ({ kind: 'note', ref: 'cut list note on ' + nm(p.id), ids: [p.id] }));
    const mech = R.errors.concat(R.warnings).filter(m => (m.parts || []).some(id => scope.has(String(id))) || bs.some(b => m.msg.includes('Bore ' + b.id)));
    const checks = [];
    checks.push({ check: 'Dimensions of ' + touch.map(id => '{#' + id + '}').join(' ') + ': cut list re-derived by hand from PARAMS', evidence: 'TODO', result: 'TODO' });
    for (const j of js) checks.push({ check: j.id + ' ' + (j.title || j.type) + ' ' + j.parts.map(id => '{#' + id + '}').join(' ') + ': both halves present and matching, engages, proportions (joinery.md), tools, assembly order, load path', evidence: 'TODO', result: 'TODO' });
    if (bs.length) checks.push({ check: 'Fasteners ' + bs.map(b => b.id).join(', ') + ': can be bored and fitted once assembled, length, nut engagement', evidence: 'TODO', result: 'TODO' });
    const drw = (R.stats.drawers || []).filter((d, i, all) => all.findIndex(x => x.name === d.name) === i && (plan.drawers || []).some(rec => rec.name === d.name && [].concat(rec.box || [], rec.slides || [], rec.front && rec.front.part || []).map(String).some(id => touch.includes(id))));
    for (const d of drw) checks.push({ check: 'Drawer "' + d.name + '": box re-derived by hand from the opening and the ' + d.slide.name + ' sheet (drawers.md): width, inside width, height, length, slide length against case depth, front reveals, pull screw; slide screws clear of the bottom groove and short enough for the side, pocket-hole heights, part names (box front vs face), marks', evidence: 'TODO', result: 'TODO' });
    const drs = (R.stats.doors || []).filter((d, i, all) => all.findIndex(x => x.name === d.name) === i && (plan.doors || []).some(rec => rec.name === d.name && [].concat(rec.leaves || [], rec.hinges || []).map(String).some(id => touch.includes(id))));
    for (const d of drs) checks.push({ check: 'Doors "' + d.name + '": sizes re-derived by hand from the opening, the ' + d.style + ' reveals and the ' + d.hinge.name + ' sheet (doors.md): door width and height, overlay = k + cup distance − plate, minimum reveal at the hinge edge, hinge count for height and weight, hinge positions, cup bore, pull screw', evidence: 'TODO', result: 'TODO' });
    if (mates.size) checks.push({ check: 'Mates ' + [...mates.keys()].map(id => '{#' + id + '}').join(' ') + ': still fit, clearances to anything that moves', evidence: 'TODO', result: 'TODO' });
    checks.push({ check: 'Paperwork: ' + paper.map(p => p.ref).join('; '), evidence: 'TODO', result: 'TODO' });
    if (diff && diff.parts.some(d => d.unlisted)) checks.push({ check: 'Also moved, not listed in the change: ' + diff.parts.filter(d => d.unlisted).map(d => '{#' + d.id + '}').join(' '), evidence: 'TODO', result: 'TODO' });
    const existing = (plan.review || []).find(x => x.change === c.id);
    const halves = js.map(j => j.id + ' ' + j.type + ' ' + j.parts.map(nm).join(' + ') + ': ' + jointHalves(M, j, bores, F));
    res.push({ drawers: drw, doors: drs, change: c, touch, halves, mates: [...mates].map(([id, via]) => ({ id, via })), joints: js.map(j => j.id), bores: bs.map(b => b.id), paper: paper.concat(notes), mech, existing: !!existing,
      record: { rev: c.rev, change: c.id, verdict: 'TODO', mates: [...mates.keys()], checks } });
  }
  if (flags.has('--json')) { console.log(JSON.stringify({ check: { errors: R.errors, warnings: R.warnings }, validation: V, diff, changes: res }, null, 2)); return; }
  const P = [];
  P.push('# Review worksheet: ' + (meta.title || src) + ', Rev ' + (meta.rev || '?'));
  P.push('Model check: ' + R.errors.length + ' errors, ' + R.warnings.length + ' warnings. Validation: ' + (V.length ? V.length + ' notes' : 'ok') + '.');
  if (R.errors.length) P.push('Fix the model check errors before reviewing: ' + R.errors.map(e => e.code).join(', '));
  if (diff) {
    P.push('', '## What changed since ' + opt('--base'));
    if (!diff.parts.length && !diff.other.length) P.push('Nothing in the model or hardware changed.');
    for (const d of diff.parts) P.push('- ' + nm(d.id) + ': ' + d.what.join('; ') + (d.unlisted ? '  ← not in any change\'s parts' : ''));
    for (const x of diff.other) P.push('- ' + x);
  }
  for (const r of res) {
    P.push('', '## ' + r.change.id + ': ' + (r.change.summary || ''));
    if (r.change.reason) P.push('Reason: ' + r.change.reason);
    P.push('Touches: ' + r.touch.map(nm).join(', '));
    // curves and angles on these parts, for the grain, tool and blank checks
    const shaped = r.touch.map(id => M.byId[id]).filter(p => p && p.local.shapes.length);
    if (shaped.length) P.push('Shaped: ' + shaped.map(p => nm(p.id) + ' (' + [...new Set(p.local.shapes.map(sh => sh.kind))].join(', ') + ': ' + (core.measures(p).notes.join('; ') || 'no angle or radius') + ')').join(', ') + '. Check the blank, grain along each curve, the tool for each radius, and that every angle and radius here is one the builder can set or lay out (the layout drawings dimension each).');
    P.push('Mates: ' + (r.mates.length ? r.mates.map(m => nm(m.id) + ' (' + m.via.join(', ') + ')').join(', ') : 'none'));
    P.push('Joints in scope: ' + (r.joints.join(', ') || 'none') + (r.bores.length ? '. Bores: ' + r.bores.join(', ') : ''));
    if (r.halves.length) { P.push('Joints and fittings, both halves (verify each against the drawings, steps and hardware list):'); for (const h of r.halves) P.push('  - ' + h); }
    for (const d of r.drawers || []) { const b = d.box || {}, c = d.clear || {}; P.push('Drawer "' + d.name + '" (' + d.count + '): opening ' + F(d.opening.w) + ' x ' + F(d.opening.h) + ' x ' + F(d.opening.d) + ', ' + d.slide.name + (d.length ? ' ' + F(d.length) : '') + (d.slide.kind === 'side' ? ' (clearance ' + F(d.slide.clear[0]) + '-' + F(d.slide.clear[1]) + ' a side)' : d.slide.kind === 'under' ? ' (inside width = opening - ' + F(d.slide.k) + ', sides ' + F(d.slide.side[0]) + '-' + F(d.slide.side[1]) + ', recess ' + F(d.slide.recess) + ')' : '') + '; box ' + (b.w ? F(b.w) + ' x ' + F(b.h) + ' x ' + F(b.d) + (b.side ? ', ' + F(b.side) + ' sides' : '') + '; gaps ' + F(c.left) + ' / ' + F(c.right) + ', ' + F(c.below) + ' below, ' + F(c.above) + ' above' : 'not found') + (d.front ? '; front ' + F(d.front.w) + ' x ' + F(d.front.h) : '') + (d.screwLine ? '; slide screw line ' + F(d.screwLine.line) + ' up the side, lowest reach ' + F(d.screwLine.low) + (b.groove ? ', groove top ' + F(b.groove.top) : '') : '') + (d.slideScrew ? '; slide screw ' + F(d.slideScrew.len) + (d.slideScrew.assumed ? ' (assumed)' : '') + ' into ' + F(b.side) + ' sides' : '') + (d.pockets ? '; pocket holes ' + d.pockets.map(v => F(v)).join(', ') + ' up' : '') + (d.estimated ? '; ESTIMATED ' + d.estimated.join(', ') : '') + '.'); }
    for (const d of r.doors || []) for (const L of d.leaves) P.push('Doors "' + d.name + '" (' + d.count + ', ' + L.side + ' leaf): opening ' + F(d.opening.w) + ' x ' + F(d.opening.h) + ', ' + d.style + ', ' + d.hinge.name + '; door ' + F(L.w) + ' x ' + F(L.h) + ' x ' + F(L.t) + ', edges L ' + F(L.edges.left) + ' R ' + F(L.edges.right) + ' T ' + F(L.edges.top) + ' B ' + F(L.edges.bottom) + ' (+ overlay, - reveal)' + (d.gap != null ? ', gap ' + F(d.gap) : '') + (L.cup != null ? '; cup ' + L.cup + ' mm, plate ' + L.plate + ' mm' + (L.hingeOverlay != null ? ' -> hinge gives ' + L.hingeOverlay + ' mm' : '') : '') + (L.minReveal != null ? '; min reveal ' + L.minReveal + ' mm' : '') + (L.hinges ? '; ' + L.hinges.length + ' hinges (needs ' + L.need + ', ~' + Math.round(L.weight) + ' lb)' : '') + '.');
    P.push('Mechanical checks on these parts: ' + (r.mech.length ? '' : 'all pass (interference, seating, contact, walls, bores, tools)'));
    for (const m of r.mech) P.push('  - ' + m.code + ': ' + m.msg);
    P.push('Paperwork to re-read:');
    for (const p of r.paper) P.push('  - ' + p.ref + (p.ids.length ? ' [' + p.ids.join(', ') + ']' : ''));
    P.push('Record ' + (r.existing ? '(this change already has a review entry; compare it with this one)' : 'skeleton (fill evidence with numbers and part numbers, set each result to pass, fixed, flag or fail, and the verdict to the worst line)') + ':');
    const rec = r.record, q = JSON.stringify;
    P.push('```js', '{ rev: ' + q(rec.rev) + ', change: ' + q(rec.change) + ', verdict: ' + q(rec.verdict) + ', mates: ' + q(rec.mates) + ',', '  checks: [');
    rec.checks.forEach((c, i) => P.push('    { check: ' + q(c.check) + ',', '      evidence: ' + q(c.evidence) + ', result: ' + q(c.result) + ' }' + (i < rec.checks.length - 1 ? ',' : '')));
    P.push('  ] }', '```');
  }
  P.push('', 'Attack every line with references/adversarial-review.md. A passing check is not a passing review.');
  console.log(P.join('\n'));
}
// What the model has for each half of a joint: mortises cut for tenons, cuts filled by a mating
// part, bores. "none" on a joint that needs them is what the reviewer must fail.
function jointHalves(M, j, bores, F) {
  const ids = j.parts.map(String), out = [];
  // a tenon belongs to the tenon joint that names both parts, not to every joint that lists them
  const own = m => /tenon/.test(j.type) || !(plan.joints || []).some(k => k !== j && /tenon/.test(k.type) && k.parts.map(String).includes(m.host) && k.parts.map(String).includes(m.guest));
  const ms = M.mortises.filter(m => ids.includes(m.host) && ids.includes(m.guest) && own(m));
  const size = b => [0, 1, 2].map(a => b.max[a] - b.min[a]).filter(v => v > 1e-6).sort((a, c) => a - c).map(F).join(' x ');
  if (ms.length) {
    const groups = {};
    for (const m of ms) { const k = '#' + m.guest + ' tenon ' + size(m.tenon) + ' in #' + m.host + ' mortise ' + size(m.box) + (m.through ? ' (through)' : ''); groups[k] = (groups[k] || 0) + 1; }
    for (const k in groups) out.push(groups[k] + ' x ' + k);
  } else if (/tenon/.test(j.type)) out.push('no tenon in a mortise (MISSING)');
  const housed = new Set();
  for (const a of ids) for (const b of ids) if (a !== b && M.byId[a] && M.byId[b]) {
    for (const IA of M.byId[a].instances) for (const c of IA.cuts) if (!c.mortise) for (const IB of M.byId[b].instances) if (IB.pre && IB.pre.cells.some(cell => core.inter(cell, c))) housed.add('#' + a + ' cut ' + size(core.inter(c, IA.pre.bbox || c) || c) + ' filled by #' + b);
  }
  out.push(...housed);
  const bs = bores.filter(b => b.joint === j.id);
  if (bs.length) out.push(bs.map(b => b.id + ' ' + (b.label || b.kind) + ' ' + F(core.parseLen(b.d)) + (b.copies ? ' x' + b.copies.length : '')).join(', '));
  if (j.fasteners) out.push('fasteners: ' + j.fasteners);
  return out.join('; ') || 'contact only';
}
function baseDiff() {
  const b = opt('--base'); if (!b) return null;
  const B = load(b), F = v => core.fmt(v);
  // The base only needs its model, not a model check: a big plan's check takes seconds and most of
  // the 512 MB the runner allows, and checking both plans twice ran large plans (300 slats) out of memory.
  const MB = core.normalize(B), MA = R.model;
  const worldOf = M => { const w = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }; for (const p of M.parts) for (const I of p.instances) if (I.bbox) for (let a = 0; a < 3; a++) { w.min[a] = Math.min(w.min[a], I.bbox.min[a]); w.max[a] = Math.max(w.max[a], I.bbox.max[a]); } return w; };
  const wb = worldOf(MB);
  const parts = [], other = [];
  // compare positions about the model's center (x, y) and floor (z), so growing the piece from one
  // end does not report every part as moved
  const ref = w => [(w.min[0] + w.max[0]) / 2, (w.min[1] + w.max[1]) / 2, w.min[2]];
  const ra = ref(R.stats.world), rb = ref(wb);
  const box = (I, o) => I.bbox ? I.bbox.min.concat(I.bbox.max).map((v, i) => (v - o[i % 3]).toFixed(4)).join(',') : '';
  for (const p of MA.parts) {
    const q = MB.byId[p.id];
    if (!q) { parts.push({ id: p.id, what: ['new part'] }); continue; }
    const what = [];
    for (const k of ['t', 'w', 'l']) if (p[k] != null && q[k] != null && Math.abs(p[k] - q[k]) > 1e-4) what.push(k.toUpperCase() + ' ' + F(q[k]) + ' → ' + F(p[k]));
    if (p.qty !== q.qty) what.push('qty ' + q.qty + ' → ' + p.qty);
    if (p.material !== q.material) what.push('material ' + q.material + ' → ' + p.material);
    const cutKey = x => x.local.cuts.concat(x.local.tenons).map(a => a.min.concat(a.max).map(v => v.toFixed(4)).join(',')).sort().join('|');
    if (cutKey(p) !== cutKey(q)) what.push('joinery cut differently');
    const shapeKey = x => JSON.stringify((x.shape || []).filter(core.isShape));
    if (shapeKey(p) !== shapeKey(q)) what.push('curves or angles reshaped');
    const moved = p.instances.filter((I, i) => q.instances[i] && box(I, ra) !== box(q.instances[i], rb));
    if (moved.length) {
      const I = moved[0], J0 = q.instances[I.index];
      const d = [0, 1, 2].map(a => (I.bbox.min[a] - ra[a]) - (J0.bbox.min[a] - rb[a]));
      what.push(moved.length + ' of ' + p.instances.length + ' copies moved' + (d.some(v => Math.abs(v) > 1e-4) ? ' (first by ' + d.map(v => F(v)).join(', ') + ' in x, y, z, about the center)' : ''));
    }
    if (what.length) parts.push({ id: p.id, what });
  }
  for (const q of MB.parts) if (!MA.byId[q.id]) parts.push({ id: q.id, what: ['removed'] });
  const ov = R.stats.overall, ob = [0, 1, 2].map(a => wb.max[a] - wb.min[a]);
  if (ov && ob && ov.some((v, i) => Math.abs(v - ob[i]) > 1e-4)) other.push('Overall ' + ob.map(F).join(' × ') + ' → ' + ov.map(F).join(' × '));
  const hw = x => (x.hardware || []).map(h => h.qty + ' ' + h.item);
  const ha = hw(plan), hb = hw(B);
  for (const h of hb) if (!ha.includes(h)) other.push('Hardware removed or changed: ' + h);
  for (const h of ha) if (!hb.includes(h)) other.push('Hardware added or changed: ' + h);
  const bk = (x, o) => core.expandBores(x).map(b => b.key + ' ' + b.at.map((v, i) => (v - o[i]).toFixed(3)).join(',') + ' ' + b.len + ' ' + b.depth);
  const ba = bk(plan, ra), bb = bk(B, rb);
  const movedB = [...new Set(ba.filter(x => !bb.includes(x)).map(x => x.split(' ')[0].split('.')[0]))];
  if (movedB.length) other.push('Bores moved or resized: ' + movedB.join(', '));
  return { parts, other };
}
