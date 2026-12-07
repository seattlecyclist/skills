#!/usr/bin/env node
/* Self-test: the castle bed passes clean, each deliberate break is caught, and the helpers,
 * validation, automatic explode and review worksheet behave.
 *   node scripts/selftest.js
 */
const path = require('path');
const { execFileSync } = require('child_process');
const C = require('./plan-core.js');
const J = require('./joints.js');
const X = require('./explode.js');
const { prepare } = require('./plan-load.js');
const { validate } = require('./validate.js');
const bed = require('../examples/castle-bed/plan.js');
const BED = path.join(__dirname, '../examples/castle-bed/plan.js');
const part = (p, id) => p.parts.find(x => x.id === id);
const params = f => { const P = JSON.parse(JSON.stringify(bed.PARAMS)); f(P); return P; };
const make = P => prepare(bed(P || bed.PARAMS, J));
const has = (R, code) => R.errors.concat(R.warnings).some(e => e.code === code);

// model check: each break must be caught by the code given
const cases = [
  ['clean plan', () => {}, R => !R.errors.length && !R.warnings.length],
  ['post slots removed', p => { part(p, '1').shape = part(p, '1').shape.slice(0, 1); }, R => has(R, 'interference')],
  ['cut list length wrong', p => { part(p, '3').l = 90; }, R => has(R, 'dims')],
  ['tenon breaks out of its rail', p => { const s = part(p, '11'); const t = s.shape.find(x => x.role === 'tenon'); t.box[2] -= 4.5; t.box[5] += 4.5; s.l += 4.5; }, R => has(R, 'tenon-seat') || has(R, 'dims')],
  ['joint not declared', p => { p.joints = p.joints.filter(j => j.id !== 'J8'); }, R => has(R, 'undeclared-contact')],
  ['headboard pulled off the rails', p => { ['8', '9', '10', '11'].forEach(id => part(p, id).instances.forEach(i => { i.at[1] += 1; })); p.bores = []; }, R => has(R, 'floating') && has(R, 'joint-no-contact')],
  ['castle towers too thin', p => Object.assign(p, make(params(P => { P.railT = 2.5; }))), R => has(R, 'castle-tower')],
  ['tenon too thick', p => { const s = part(p, '9'); s.shape.filter(x => x.role === 'tenon').forEach(t => { t.box[1] = 0.1; t.box[4] = 1.05; }); }, R => has(R, 'tenon-ratio')],
  ['quantity mismatch', p => { part(p, '7').qty = 13; }, R => has(R, 'qty')],
  ['title block size wrong', p => { p.meta.overall.w = 70; }, R => has(R, 'overall')],
  // the three problems the Rev C review found by hand, now caught by the check
  ['barrel nuts under the corner post (2" overhang)', p => { Object.assign(p, make(params(P => { P.ext = 2; }))); delete p.meta.overall; }, R => has(R, 'bore-blocked')],
  ['counterbore too small for the washer', p => { p.bores[0].counterbore.d = 0.625; }, R => has(R, 'counterbore')],
  ['castle slots listed for a dado stack', p => { part(p, '1').shape.forEach(s => { if (s.cut) s.tool = 'dado'; }); }, R => has(R, 'tool-depth')],
  ['cross-bolt too short for its nut', p => { p.bores[0].len = 7; }, R => has(R, 'bolt-short')],
  ['bolt line misses the nut', p => { p.bores[1].copies.forEach(c => { c.at[2] -= 1; }); }, R => has(R, 'bolt-misses-nut')],
  ['cleat screw too short', p => { p.bores[4].len = 1.5; }, R => has(R, 'screw-length')],
  ['slat screw comes through the cleat', p => { p.bores[5].len = 3; }, R => has(R, 'fastener-exits')],
  ['bit too short for the cross-bolt', p => { p.bores[0].bit = 6; }, R => has(R, 'bit-reach')],
  // every joint has both halves: tenons in mortises, housings filled, dowels bored
  ['mortise-and-tenon joint with no tenons', p => { p.parts.forEach(q => { if (q.shape) q.shape = q.shape.filter(s => s.role !== 'tenon'); }); }, R => has(R, 'joint-no-mortise')],
  ['joint called a dado with no dado cut', p => { p.joints.find(j => j.type === 'screwed').type = 'dado'; }, R => has(R, 'joint-no-housing')],
  ['dowel joint with no bores', p => { p.joints.find(j => j.id === 'J4').type = 'dowel'; }, R => has(R, 'joint-no-bore')]
];
let fail = 0;
const out = (ok, name, why) => { if (!ok) fail++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok || !why ? '' : '  -> ' + why)); };
for (const [name, mut, ok] of cases) {
  const p = make(); mut(p);
  const R = C.check(p);
  out(ok(R), name, JSON.stringify(R.errors.concat(R.warnings).map(e => e.code)));
}

// validation
const vcases = [
  ['bed validates clean', () => {}, V => !V.length],
  ['typo in a key', p => { part(p, '1').qyt = 4; }, V => V.some(v => v.level === 'warn' && /qyt/.test(v.at))],
  ['chip to a missing part', p => { p.steps[0].text += ' {#99}'; }, V => V.some(v => v.level === 'error' && /\{#99\}/.test(v.msg))],
  ['verdict that is not the worst line', p => { p.review[1].verdict = 'flag'; }, V => V.some(v => v.level === 'error' && /verdict/.test(v.at))],
  ['change with no review', p => { p.revisions[2].changes.push({ id: 'C7', summary: 'x', parts: ['1'] }); }, V => V.some(v => /C7 has no review/.test(v.msg))],
  ['review left as TODO', p => { p.review[0].checks[0].evidence = 'TODO'; }, V => V.some(v => /TODO/.test(v.msg))],
  ['step names a missing part', p => { p.steps[0].parts.push('42'); }, V => V.some(v => v.level === 'error' && /42/.test(v.msg))],
  ['crossing detail leaders warn, never fail', p => { (p.details = p.details || []).push({ title: 'X', items: [{ callout: [0, 0, '1'], to: [4, 4] }, { callout: [4, 0, '2'], to: [0, 4] }] }); }, V => V.some(v => v.level === 'warn' && /balloons 1 and 2 cross/.test(v.msg)) && !V.some(v => v.level === 'error')]
];
for (const [name, mut, ok] of vcases) { const p = make(); mut(p); const V = validate(p); out(ok(V), 'validate: ' + name, JSON.stringify(V)); }

// paperwork: fractions read and print as written, typed dimension labels and sizes in the steps match the model
out(C.parseLen('13/16') === 0.8125 && C.parseLen('15/16"') === 0.9375 && C.parseLen('1-13/16') === 1.8125 && C.parseLen('1 1/2') === 1.5,
  'parseLen: 13/16 is 13/16, not 1-3/16', [C.parseLen('13/16'), C.parseLen('15/16"')].join(' '));
{
  const r = C.labelClaim('1/2" to 17/32"'), g = C.labelClaim('3/4" gap'), n = C.labelClaim('3-3/8"');
  out(r.lo === 0.5 && r.hi === 0.53125 && g.lo === 0.75 && n.lo === 3.375 && n.hi === 3.375 && C.labelClaim('R 2"') === null && C.labelClaim('2x4') === null,
    'labelClaim: lengths, ranges and trailing words read; radii and counts left to people', JSON.stringify([r, g, n]));
  const L = C.textLengths('Rout a 1/4"-deep, 13/16" dado, a 1 1/2 in strip and a 12 mm hole').map(x => x.v);
  out(JSON.stringify(L) === JSON.stringify([0.25, 0.8125, 1.5, 12 / 25.4]), 'textLengths reads sizes from a step', JSON.stringify(L));
}
{
  const p = make(); (p.details = p.details || []).push({ title: 'Rail end', items: [{ dim: [0, 0, 0, 1.5], off: 0.5, text: '1-3/4"' }, { dim: [0, 0, 2, 0], off: 0.5, text: '2" typ.' }] });
  const R = C.check(p), bad = R.errors.filter(e => e.code === 'dim-label');
  out(bad.length === 1 && /1-3\/4/.test(bad[0].msg) && /1-1\/2/.test(bad[0].msg), 'check: a typed dimension label that disagrees with the distance drawn is an error; one that agrees passes', JSON.stringify(bad));
}
{
  const p = make(), sp = p.parts.find(x => x.id === '3'), wrong = sp.t + 0.0625;
  p.steps = [{ title: 'Groove', text: 'Plow a ' + C.fmt(wrong) + ' groove for the rail {#3}.', parts: ['3'] }];
  const R = C.check(p);
  out(R.warnings.some(w => w.code === 'text-size' && /#3/.test(w.msg)), 'check: a step size 1/16" off the part it names, matching nothing in the plan, is flagged', JSON.stringify(R.warnings.filter(w => w.code === 'text-size')));
  p.steps[0].text = 'Plow a ' + C.fmt(sp.t) + ' groove for the rail {#3}.';
  out(!C.check(p).warnings.some(w => w.code === 'text-size'), 'check: the same step with the part\'s real size is quiet', '');
}

{
  // shop error: a tray resting between two sides butt-joined to a bottom. With 1/64" to spare it binds
  // in a share of builds; with 1/16" it never does. Seeded, so the answer never changes.
  const box = g => ({ meta: { title: 't' }, parts: [
    { id: '1', name: 'Bottom', t: 0.75, w: 12, l: 24, stock: 'solid', shape: [{ box: [0, 0, 0, 24, 12, 0.75] }], instances: [{ at: [0, 0, 0] }] },
    { id: '2', name: 'Sides', t: 0.75, w: 12, l: 20, stock: 'solid', shape: [{ box: [0, 0, 0, 0.75, 12, 20] }], instances: [{ at: [0, 0, 0.75] }, { at: [23.25, 0, 0.75] }] },
    { id: '3', name: 'Tray', t: 0.75, w: 10, l: 22.5 - g, stock: 'solid', shape: [{ box: [0, 0, 0, 22.5 - g, 10, 0.75] }], instances: [{ at: [0.75 + g / 2, 1, 0.75] }] }],
    joints: [{ type: 'butt', parts: ['1', '2'] }, { type: 'rests', parts: ['3', '1'] }] });
  const tight = C.check(box(1 / 64)), loose = C.check(box(1 / 16)), w = tight.warnings.filter(x => x.code === 'fragile-fit');
  out(w.length === 1 && /#3 Tray/.test(w[0].msg) && /Leave at least 1\/16"/.test(w[0].msg) && JSON.stringify(C.check(box(1 / 64)).stats.shop) === JSON.stringify(tight.stats.shop),
    'shop error: a tray with 1/64" to spare between sides that hold it binds in some simulated builds, every time the same', JSON.stringify(w));
  out(!loose.warnings.some(x => x.code === 'fragile-fit' || x.code === 'stack-up') && loose.passes.some(x => x.code === 'shop-error'), 'shop error: with 1/16" to spare it fits in every build', JSON.stringify(loose.stats.shop));
  const r = C.shopSweep(C.normalize(box(1 / 64)), box(1 / 64), { saw: 0, thickness: 0 });
  out(r.fits.length === 1 && !r.bad.length, 'shop error: with perfect cuts the same tray fits', JSON.stringify(r.fits.map(f => f.rate)));
}

{
  // shelf sag: a 3/4" pine shelf between two sides. 24" holds books; 48" sags past 0.02" per foot,
  // and an oak edge strip glued under the front brings a 36" span back.
  const shelfPlan = (span, strip) => ({ meta: { title: 't' }, parts: [
    { id: '1', name: 'Sides', t: 0.75, w: 10, l: 20, stock: 'solid', material: 'Pine', shape: [{ box: [0, 0, 0, 0.75, 10, 20] }], instances: [{ at: [0, 0, 0] }, { at: [span + 0.75, 0, 0] }] },
    { id: '2', name: 'Shelf', t: 0.75, w: 10, l: span + 0.5, stock: 'solid', material: 'Pine', shape: [{ box: [0, 0, 0, span + 0.5, 10, 0.75] }, { cut: [0, 0, 0, 0, 0, 0] }].slice(0, 1), instances: [{ at: [0.5, 0, 10] }] }
  ].concat(strip ? [{ id: '3', name: 'Edge Strip', t: 0.75, w: 2, l: span, stock: 'solid', material: 'White oak', shape: [{ box: [0, 0, 0, span, 0.75, 2] }], instances: [{ at: [0.75, -0.75, 8.75] }] }] : []),
    joints: [{ type: 'dado', parts: ['1', '2'] }].concat(strip ? [{ type: 'glued', parts: ['2', '3'] }] : []) });
  const sagOf = R => R.warnings.filter(w => w.code === 'shelf-sag');
  out(!sagOf(C.check(shelfPlan(24))).length && sagOf(C.check(shelfPlan(48))).length === 1 && sagOf(C.check(shelfPlan(36))).length === 1 && !sagOf(C.check(shelfPlan(36, true))).length,
    'shelf sag: 24" of 3/4" pine holds books, 36" and 48" sag, an oak strip under the front stiffens 36"', JSON.stringify(sagOf(C.check(shelfPlan(48)))));
}
{
  // wood movement: a 13" white oak panel floating in grooves needs about 3/32" to grow (half of 0.19")
  const panel = g => ({ meta: { title: 't' }, parts: [
    { id: '1', name: 'Stiles', t: 0.75, w: 2, l: 20, stock: 'solid', material: 'White oak', shape: [{ box: [0, 0, 0, 2, 0.75, 20] }, { cut: [1.5, 0.25, 0, 0.5, 0.25, 20] }], instances: [{ at: [0, 0, 0] }, { at: [16, 0, 0], mirror: 'x' }] },
    { id: '2', name: 'Panel', t: 0.25, w: 13 - 2 * g, l: 20, stock: 'solid', material: 'White oak', shape: [{ box: [0, 0, 0, 13 - 2 * g, 0.25, 20] }], instances: [{ at: [1.5 + g, 0.25, 0] }] }],
    joints: [{ type: 'floating panel', parts: ['1', '2'] }] });
  const tight = C.check(panel(1 / 32)), roomy = C.check(panel(1 / 16));
  out(tight.warnings.some(w => w.code === 'wood-movement' && /#2 Panel/.test(w.msg)) && !roomy.warnings.some(w => w.code === 'wood-movement') && roomy.passes.some(p => p.code === 'wood-movement'),
    'wood movement: a solid oak panel with 1/16" in all is flagged; with 1/8" it has room', JSON.stringify(tight.warnings.filter(w => w.code === 'wood-movement')));
}
{
  // tip-over: the eight-drawer dresser on a recessed plinth tips with every drawer out and full of
  // clothes (16 CFR 1261) and with one per bank on interlocks; a wall-hung piece is not tested
  const dr = require('../examples/modern-dresser/plan.js'), dp = typeof dr === 'function' ? dr(dr.PARAMS, J) : dr;
  const p0 = JSON.parse(JSON.stringify(dp)), R0 = C.check(p0);
  const p1 = JSON.parse(JSON.stringify(dp)); p1.drawers.forEach(d => { d.interlock = 'one drawer per bank'; });
  const p2 = JSON.parse(JSON.stringify(dp)); p2.meta.mount = 'wall';
  out(R0.warnings.some(e => e.code === 'tip-over' && /every drawer open and filled/.test(e.msg)) && !C.check(p2).warnings.some(e => e.code === 'tip-over'),
    'tip-over: a dresser that tips with every drawer out and full is flagged (an error once F2057-23 is confirmed: meta.check.tip_fail); a wall-hung one is not tested', JSON.stringify(R0.errors.filter(e => e.code === 'tip-over')));
  const R1 = C.check(p1), t1 = R1.warnings.find(e => e.code === 'tip-over');
  const p3 = JSON.parse(JSON.stringify(dp)); (p3.meta.check = p3.meta.check || {}).tip_fail = true;
  out(C.check(p3).errors.some(e => e.code === 'tip-over'), 'tip-over: meta.check.tip_fail makes it an error');
  out(t1 && /child/.test(t1.msg) && !/add an interlock/.test(t1.msg), 'tip-over: with interlocks only the worst drawer per bank opens; the 60 lb child test still decides', t1 && t1.msg);
}

{
  // drawer path: a block standing in front of a drawer stops it opening; the dresser's eight run clear
  const dr = require('../examples/modern-dresser/plan.js'), dp = typeof dr === 'function' ? dr(dr.PARAMS, J) : dr;
  const R0 = C.check(JSON.parse(JSON.stringify(dp)));
  const p1 = JSON.parse(JSON.stringify(dp)), d0 = p1.drawers[0], at = d0.opening.at[0].map(C.parseLen);
  p1.parts.push({ id: '99', name: 'Stop Block', t: 1, w: 1, l: 1, stock: 'solid', shape: [{ box: [0, 0, 0, 1, 1, 1] }], instances: [{ at: [at[0] + 4, -6, at[2] + 1] }] });
  const e = C.check(p1).errors.filter(x => x.code === 'drawer-path');
  out(R0.passes.some(x => x.code === 'drawer-path') && !R0.errors.some(x => x.code === 'drawer-path') && e.length === 1 && /#99 Stop Block/.test(e[0].msg),
    'drawer path: a block in front of a drawer stops it opening; the dresser\'s drawers run clear', JSON.stringify(e));
}

// joint helpers on a small carcass: a shelf dadoed into two sides, an apron tenoned into two legs
{
  const side = x => ({ at: [x, 0, 0] });
  const sides = { id: '1', name: 'Sides', qty: 2, t: 0.75, w: 11.25, l: 30, stock: 'solid', shape: [{ box: [0, 0, 0, 0.75, 11.25, 30] }], instances: [side(0), { at: [24, 0, 0], mirror: 'x' }] };   // the right side mirrored, so its dado faces in
  const shelf = { id: '2', name: 'Shelf', qty: 1, t: 0.75, w: 11.25, l: 22.5, stock: 'solid', shape: [{ box: [0, 0, 0, 22.5, 11.25, 0.75] }], instances: [{ at: [0.75, 0, 12] }] };
  const legs = { id: '3', name: 'Legs', qty: 2, t: 1.75, w: 1.75, l: 29, stock: 'solid', shape: [{ box: [0, 0, 0, 1.75, 1.75, 29] }], instances: [{ at: [40, 0, 0] }, { at: [70, 0, 0] }] };
  const apron = { id: '4', name: 'Apron', qty: 1, t: 0.75, w: 4, stock: 'solid', shape: [{ box: [0, 0, 0, 28.25, 0.75, 4] }], instances: [{ at: [41.75, 0.5, 24] }] };
  const js = [J.dado({ host: sides, guest: shelf }), J.mortiseTenon({ rail: apron, hosts: [legs] })];
  out(shelf.l === 23 && sides.shape.filter(s => s.cut).length === 1, 'J.dado lengthens the shelf by both 1/4" dados (a third of the side) and cuts one dado per side', 'shelf.l ' + shelf.l);
  const tn = apron.shape.filter(s => s.role === 'tenon');
  out(tn.length === 4 && tn.every(t => t.box[4] === 0.25 && t.box[3] === 1.1875 && t.box[5] === 1.25) && apron.l === 30.625,
    'J.mortiseTenon: 1/4" tenons (a third of 3/4"), 1-3/16" long (2/3 of the leg), twinned (3" would be 12x), l updated', JSON.stringify(tn.map(t => t.box)) + ' l ' + apron.l);
  const M = C.normalize({ parts: [legs, apron], joints: [js[1]] });
  const lm = M.byId['3'].local.cuts.filter(c => c.mortise), tw = M.byId['4'].local.tenons;
  out(M.mortises.length === 4 && lm.length === 2 && lm.every(c => tw.some(t => [0, 1, 2].every(k => Math.abs((c.max[k] - c.min[k]) - (t.max[k] - t.min[k])) < 1e-6))) && M.byId['3'].instances.every(I => I.cuts.filter(c => c.mortise).length === 2),
    'J.mortiseTenon tenons get matching mortises cut in every leg (in the drawings and the 3D)', JSON.stringify(M.mortises.map(m => m.box)));
  const U = C.normalize({ parts: JSON.parse(JSON.stringify([legs, apron])), joints: [] });
  out(!U.mortises.length && has(C.check({ meta: { title: 't' }, parts: JSON.parse(JSON.stringify([legs, apron])), joints: [] }), 'tenon-undeclared'), 'no mortise is cut for a tenon whose joint is not declared; the check reports it');
  for (const [name, ps, j] of [['carcass', [sides, shelf], js[0]], ['leg and apron', [legs, apron], js[1]]]) {
    const R = C.check({ meta: { title: 't' }, parts: ps, joints: [j] });
    out(!R.errors.length && !R.warnings.length, 'helper-built ' + name + ' passes the model check', JSON.stringify(R.errors.concat(R.warnings).map(e => e.msg)));
  }
  let threw = false; try { const a = JSON.parse(JSON.stringify(sides)); delete a.instances[1].mirror; J.dado({ host: a, guest: JSON.parse(JSON.stringify(shelf)) }); } catch (e) { threw = /different cuts|must touch/.test(e.message); }
  out(threw, 'helpers refuse copies that would need different cuts');
}

// automatic explode: the bed with every vector removed explodes with nothing passing through anything
{
  const p = bed(bed.PARAMS, J);
  p.parts.forEach(q => q.instances.forEach(i => delete i.explode));
  prepare(p);
  const hit = X.collisions(p), lifted = p.parts.find(q => q.id === '7').instances.every(i => i.explode[2] > p.parts.find(q => q.id === '3').instances[0].explode[2]);
  out(!hit.length && lifted, 'auto explode: no collisions, slats above the side rails', JSON.stringify(hit));
  out(!X.collisions(make()).length, 'hand-set explode on the bed: no collisions');
}

// anti-collision: at full explode no two parts' blanks overlap. A frame-and-panel door is the case
// that broke: the panel lifts out of the bottom rail's groove and used to sit through the top rail.
{
  const blanks = p => {
    const M = C.normalize(p), it = [], hits = [];
    for (const q of M.parts) for (const I of q.instances) if (I.bbox) it.push({ id: q.id + '#' + (I.index + 1), bs: I.adds.map(a => ({ min: a.min.map((v, k) => v + I.explode[k]), max: a.max.map((v, k) => v + I.explode[k]) })) });
    for (let i = 0; i < it.length; i++) for (let j = i + 1; j < it.length; j++) if (it[i].bs.some(a => it[j].bs.some(b => [0, 1, 2].every(k => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) > 1 / 64)))) hits.push(it[i].id + '/' + it[j].id);
    return hits;
  };
  const door = () => ({
    meta: { title: 'door' }, sections: [{ id: 'A', title: 'Door' }],
    parts: [
      { id: '1', name: 'Stile', section: 'A', t: 0.75, w: 2.5, l: 30, stock: 'solid', shape: [{ box: [0, 0, 0, 2.5, 0.75, 30] }, { cut: [2.125, 0.25, 0, 0.375, 0.25, 30] }], instances: [{ at: [0, 0, 0] }, { at: [24, 0, 0], mirror: 'x' }] },
      { id: '2', name: 'Top rail', section: 'A', t: 0.75, w: 2.5, l: 19, stock: 'solid', shape: [{ box: [2.5, 0, 27.5, 19, 0.75, 2.5] }, { cut: [2.5, 0.25, 27.5, 19, 0.25, 0.375] }] },
      { id: '3', name: 'Bottom rail', section: 'A', t: 0.75, w: 2.5, l: 19, stock: 'solid', shape: [{ box: [2.5, 0, 0, 19, 0.75, 2.5] }, { cut: [2.5, 0.25, 2.125, 19, 0.25, 0.375] }] },
      { id: '4', name: 'Panel', section: 'A', t: 0.25, w: 19.5, l: 25.5, stock: 'sheet', shape: [{ box: [2.25, 0.25, 2.25, 19.5, 0.25, 25.5] }] }
    ],
    joints: [{ type: 'pocket screws', parts: ['1', '2'] }, { type: 'pocket screws', parts: ['1', '3'] }, { type: 'groove', parts: ['4', '1'] }, { type: 'groove', parts: ['4', '2'] }, { type: 'groove', parts: ['4', '3'] }]
  });
  const d = prepare(door()), ex = id => part(d, id).instances[0].explode;
  out(!blanks(d).length && !X.collisions(d).length && ex('2')[2] > ex('4')[2] && ex('4')[2] > ex('3')[2], 'anti-collision: the top rail lifts clear of the panel rising out of the bottom rail', JSON.stringify({ hits: blanks(d), top: ex('2'), panel: ex('4') }));
  // hand-set vectors that overlap are pushed apart too
  const h = door(); h.parts.forEach(q => (q.instances || (q.instances = [{ at: [0, 0, 0] }])).forEach(i => { i.explode = [0, 0, 0]; }));
  part(h, '4').instances[0].explode = [0, 0, 6];
  prepare(h);
  out(!blanks(h).length, 'anti-collision: overlapping hand-set vectors are pushed apart', JSON.stringify(blanks(h)));
  // the dresser and the bed exploded automatically: nothing overlaps
  for (const [name, mk] of [['dresser', () => { const m = require('../examples/modern-dresser/plan.js'); return typeof m === 'function' ? m(m.PARAMS, J) : m; }], ['bed', () => bed(bed.PARAMS, J)]]) {
    const p = mk(); p.parts.forEach(q => (q.instances || []).forEach(i => delete i.explode)); prepare(p);
    out(!blanks(p).length, 'anti-collision: the ' + name + ', exploded automatically, has no overlapping parts', JSON.stringify(blanks(p).slice(0, 5)));
  }
  // the record console: a tower divider rises 12" while the top slides 6" to the right. The divider
  // is behind the top on its own line (up) and the top is behind it on its line (right), so neither
  // part's own direction parts them; they must still come apart rather than pass through
  const slab = (id, name, b, at, explode) => ({ id, name, section: 'A', t: b[2], w: b[1], l: b[0], stock: 'sheet', shape: [{ box: [0, 0, 0].concat(b) }], instances: at.map((a, i) => ({ at: a, explode: explode[i] })) });
  const exploded = M => ({ parts: M.parts.map(q => Object.assign({}, q, { instances: q.instances.map(I => ({ at: I.at, rot: I.rot, mirror: I.mirror, explode: I.explode })) })) });
  const tw = C.normalize({ parts: [slab('1', 'Divider', [0.75, 14, 21.5], [[35.5, 0.5, 5.75]], [[0, 0, 12]]), slab('2', 'Top', [46, 13, 0.75], [[2.75, 1, 27.25]], [[6, 0, 2]])] });
  C.separate(tw, { fixed: () => true });
  out(!blanks(exploded(tw)).length, 'anti-collision: a divider rising through a top that slides sideways is parted from it', JSON.stringify(tw.parts.map(q => q.instances.map(I => I.explode))));
  // the record console as Mike saw it: a divider lifting out of the tower back's grooves was pushed up
  // over the top and stood on it, looking as if it went through. No move may carry a part past another;
  // the divider steps sideways out of the groove instead and stays under the top
  const rc = C.normalize({ parts: [slab('1', 'Divider', [0.75, 14, 21.5], [[16, 0.5, 5.75]], [[0, 0, 4]]), slab('2', 'Back', [18, 0.5, 13], [[16.5, 13, 5.75]], [[0, 0, 2]]),
    slab('3', 'Top', [46, 13, 0.75], [[2.75, 1, 27.25]], [[0, 0, 6]])] });
  C.separate(rc, { fixed: () => true });
  const rcE = id => rc.parts.find(q => q.id === id).instances[0].explode;
  out(!blanks(exploded(rc)).length && rcE('1')[2] === 4 && rcE('3')[2] === 6, 'anti-collision: a divider is never pushed up over the top it sits under', JSON.stringify(rc.parts.map(q => q.instances.map(I => I.explode))));
  // any hand-set vectors at all, even ones that send parts through each other or across the piece:
  // at full explode nothing overlaps (a part caught between two others used to see-saw out of one
  // and into the other until the passes ran out)
  {
    let seed = 7, left = 0, first = null;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let n = 0; n < 60; n++) {
      const p = bed(bed.PARAMS, J);
      for (const q of p.parts) for (const i of (q.instances || [])) { const e = [0, 0, 0], a = Math.floor(rnd() * 3); e[a] = (rnd() < 0.5 ? -1 : 1) * Math.round(rnd() * 16); if (a < 2 && rnd() < 0.5) e[2] = Math.round(rnd() * 10); i.explode = e; }
      const M = C.normalize(p); C.separate(M, { fixed: () => true });
      const hits = blanks(exploded(M)); if (hits.length) { left++; first = first || hits; }
    }
    out(!left, 'anti-collision: 60 random hand-set explodes of the bed all come apart clean', left + ' left overlapping, e.g. ' + JSON.stringify(first));
  }
  // a tall stack: 300 quarter-inch slats on a rod over a cross base. Auto explode used to lift each
  // slat 4-3/4" off the one below, so the 80" tree exploded 1,430" tall and drew as a line. The stack
  // now comes off as one block and the rod lifts out of it
  {
    const tree = () => {
      const slats = [];
      for (let i = 0; i < 300; i++) { const w = 40 - i * 0.12; slats.push({ id: String(4 + i), name: 'Slat ' + (i + 1), section: 'A', t: 0.25, w: 3.5, l: w, stock: 'solid', shape: [{ box: [-w / 2, -1.75, 0, w, 3.5, 0.25] }, { cut: [-0.28, -0.28, 0, 0.56, 0.56, 0.25] }], instances: [{ at: [0, 0, 3.5 + i * 0.25] }] }); }
      return { meta: { title: 'tree' }, sections: [{ id: 'A', title: 'Tree' }],
        parts: [
          { id: '1', name: 'Lower foot', section: 'A', t: 1.5, w: 3.5, l: 36, stock: 'solid', shape: [{ box: [-18, -0.75, 0, 36, 1.5, 3.5] }, { cut: [-0.75, -0.75, 1.75, 1.5, 1.5, 1.75] }] },
          { id: '2', name: 'Upper foot', section: 'A', t: 1.5, w: 3.5, l: 36, stock: 'solid', shape: [{ box: [-0.75, -18, 0, 1.5, 36, 3.5] }, { cut: [-0.75, -0.75, 0, 1.5, 1.5, 1.75] }] },
          { id: '3', name: 'Rod', section: 'A', t: 0.5, w: 0.5, l: 80, stock: 'solid', shape: [{ box: [-0.25, -0.25, 0.125, 0.5, 0.5, 80] }] }
        ].concat(slats),
        joints: [{ type: 'half-lap', parts: ['1', '2'] }, { type: 'rests', parts: ['1', '2', '3'].concat(slats.map(q => q.id)) }] };
    };
    const p = tree(); X.auto(p);
    const zs = p.parts.map(q => q.instances[0].explode[2]), slatZ = zs.slice(3), M = C.normalize(p);
    const tall = Math.max(...M.parts.map(q => q.instances[0].bbox.max[2] + q.instances[0].explode[2]));
    out(tall < 3 * 84 && new Set(slatZ).size === 1 && !blanks(p).length, 'auto explode: 300 stacked slats come off as one block, not one layer at a time', JSON.stringify({ tall, slats: [...new Set(slatZ)].slice(0, 5), hits: blanks(p).slice(0, 3) }));
    // a page built before the fix: the viewer collapses the stored stack the same way
    const old = tree(); old.parts.forEach((q, i) => { (q.instances = q.instances || [{ at: [0, 0, 0] }])[0].explode = [0, 0, i < 3 ? [0, 6.5, 11][i] : 9.5 + (i - 3) * 4.75]; });
    const V = C.normalize(old); C.unstack(V); C.separate(V, { fixed: () => true });
    const vt = Math.max(...V.parts.map(q => q.instances[0].bbox.max[2] + q.instances[0].explode[2]));
    out(vt < 3 * 84 && !blanks(exploded(V)).length, 'viewer: a stored 1,430" slat stack is drawn as one block', JSON.stringify({ vt }));
    // a short stack (a few shelves) keeps its layer-by-layer explode
    const bedP = bed(bed.PARAMS, J); bedP.parts.forEach(q => q.instances.forEach(i => delete i.explode)); prepare(bedP);
    const B = C.normalize(bedP), before = JSON.stringify(B.parts.map(q => q.instances.map(I => I.explode)));
    out(!C.unstack(B).length && JSON.stringify(B.parts.map(q => q.instances.map(I => I.explode))) === before, 'auto explode: the bed\'s layers are left as they are');
  }
  // separate() leaves an already clear explode alone
  out(!C.separate(C.normalize(prepare(door()))).length, 'anti-collision: a clear explode is left as it is');
}

// the dresser: a sheet-goods case with slides; it passes clean, and its fastener breaks are caught
{
  const dr = require('../examples/modern-dresser/plan.js');
  const mk = () => prepare(dr(dr.PARAMS, J));
  const p0 = mk(), R0 = C.check(p0);
  // it tips with every drawer out and full: a tip-over warning, tested below
  out(!R0.errors.length && !R0.warnings.filter(w => w.code !== 'tip-over').length && !validate(p0).length, 'dresser: clean plan', JSON.stringify(R0.errors.concat(R0.warnings).map(e => e.msg)));
  const p1 = mk(); p1.bores.find(b => b.id === 'B2').copies.forEach(c => { if (c.dir === '-x' && c.at[0] > 30) c.at[1] -= 1; });
  out(has(C.check(p1), 'bore-cross'), 'dresser: slide screws from both faces of the divider meet');
  const p2 = mk(); delete p2.bores.find(b => b.id === 'B2').hardware;
  const R2 = C.check(p2), sl = R2.warnings.filter(w => w.code === 'screw-length');
  out(sl.length === 1 && /more copies/.test(sl[0].msg), 'dresser: slide screws without `hardware` warn once, grouped across copies', JSON.stringify(sl.map(w => w.msg)));
  // drawers: the boxes are measured against the slide's numbers
  const top = R0.stats.drawers[0];
  out(R0.stats.drawers.length === 8 && Math.abs(top.clear.left - 33 / 64) < 1e-6 && Math.abs(top.box.w - (28.875 - 66 / 64)) < 1e-6 && top.box.d === 18 && top.front && top.slideAt, 'drawers: each opening measures its box, clearances, front and slide line', JSON.stringify(top.clear));
  const p3 = mk(); p3.parts.filter(q => /Top Box Sides/.test(q.name)).forEach(q => q.instances.forEach(i => { i.at[0] += i.mirror ? 0.125 : -0.125; }));
  out(has(C.check(p3), 'drawer-clearance'), 'drawers: a box 1/4" too wide for its side-mount slides fails');
  const p4 = mk(); p4.drawers[0].slide = 'blum-tandem-563h'; p4.drawers[0].length = 18;
  const R4 = C.check(p4);
  out(['drawer-inside-width', 'drawer-recess'].every(c => has(R4, c)), 'drawers: the same box on Blum Tandem fails the inside width and the bottom recess', R4.errors.filter(e => /^drawer/.test(e.code)).map(e => e.code).join(','));
  const p5 = mk(); p5.drawers[0].length = 20;
  out(has(C.check(p5), 'drawer-length'), 'drawers: a slide longer than the box fails');
  const p6 = mk(); p6.drawers[0].slide = 'acme-9000';
  out(validate(p6).some(v => v.at === 'drawers[0].slide'), 'drawers: an unknown slide is a validation error');
  const p6b = mk(); p6b.parts.push({ id: '98', name: 'Drawer Pulls', t: 0.5, w: 0.5, l: 4, stock: 'bought', shape: [{ box: [0, 0, 0, 4, 0.5, 0.5] }], instances: [{ at: [0, -1, 0] }] });
  p6b.drawers[0].box = [].concat(p6b.drawers[0].box, '98');
  const p6c = mk(); p6c.drawers[0].box = [].concat(p6c.drawers[0].box, p6c.drawers[0].front.part);
  out(validate(p6b).some(v => v.at === 'drawers[0].box' && /is a pull/.test(v.msg)) && validate(p6c).some(v => v.at === 'drawers[0].box' && /drawer front/.test(v.msg)),
    'drawers: a pull or the front listed in box is a validation error (the box check would measure them)', JSON.stringify(validate(p6b).concat(validate(p6c))));
  const p7 = mk(); delete p7.drawers[0].waive;
  out(has(C.check(p7), 'drawer-wide'), 'drawers: a box wider than the slide is long warns unless the drawer accepts it with a reason');
  const sz = C.drawerSize({ w: 22, h: 6, d: 21.5 }, C.slideSpec('accuride-3832'));
  const sz2 = C.drawerSize({ w: 22, h: 6, d: 21.5 }, C.slideSpec('blum-tandem-563h'), { side: 0.625 });
  out(sz.w === 22 - 66 / 64 && sz.length === 20 && sz2.length === 18 && Math.abs(sz2.w - (22 - 42 / 25.4 + 1.25)) < 1 / 64, 'drawers: drawerSize gives the worked examples in drawers.md', JSON.stringify([sz, sz2]));
  // the playbook checks: slide screws against the groove and through the side, pocket holes, marks
  out(top.box.groove && top.box.groove.top === 0.75 && top.screwLine && top.slideScrew.len === 0.375 && top.mark === 'A·4' && R0.stats.drawers.find(r => r.mark === 'B·1'), 'drawers: each box reports its groove, slide screw line and length, and a mark (bay, position up from the bottom)', JSON.stringify([top.box.groove, top.screwLine, top.slideScrew, top.mark]));
  const p8 = mk(); p8.drawers[0].slide_screw = '#6 x 1/2" pan-head';
  out(has(C.check(p8), 'drawer-slide-screw'), 'drawers: 1/2" slide screws in 15/32" sides can dimple through');
  const high = JSON.parse(JSON.stringify(dr.PARAMS)); high.box.groove = 2;
  out(has(C.check(prepare(dr(high, J))), 'drawer-groove-screw'), 'drawers: a groove up in the slide screw band fails');
  const p9 = mk(); p9.drawers[0].joinery = 'pocket';
  const R9 = C.check(p9);
  out(JSON.stringify(R9.stats.drawers[0].pockets) === '[1.25,3.5]' && !has(R9, 'drawer-pocket'), 'drawers: pocket-hole heights follow the box height and clear the groove', JSON.stringify(R9.stats.drawers[0].pockets));
  const mid = JSON.parse(JSON.stringify(dr.PARAMS)); mid.box.groove = 1;
  const p10 = prepare(dr(mid, J)); p10.drawers[0].joinery = 'pocket';
  out(has(C.check(p10), 'drawer-pocket'), 'drawers: a pocket hole in the bottom groove warns');
  const p11 = mk(); p11.drawers[0].opening.estimated = ['w', 'd'];
  out(has(C.check(p11), 'drawer-estimated') && !validate(p11).length, 'drawers: an estimated opening warns until it is measured');
  out(JSON.stringify([2.5, 6, 10].map(C.drawerPockets)) === '[[1.5],[1.25,5],[1.25,6.75,9]]', 'drawers: drawerPockets gives one, two or three holes by box height');
}

// doors: the wall cabinet's pair is measured against the Blum CLIP top sheet, and breaks are caught
{
  const wc = require('../examples/wall-cabinet/plan.js');
  const P0 = () => JSON.parse(JSON.stringify(wc.PARAMS));
  const mk = P => prepare(wc(P || wc.PARAMS, J));
  const p0 = mk(), R0 = C.check(p0), d0 = R0.stats.doors[0];
  out(!R0.errors.length && !R0.warnings.length && !validate(p0).length, 'wall cabinet: clean plan', JSON.stringify(R0.errors.concat(R0.warnings).map(e => e.msg)));
  out(d0.leaves.length === 2 && Math.abs(d0.leaves[0].edges.left - 0.625) < 1e-6 && d0.leaves[0].hingeOverlay === 16 && d0.leaves[0].hinges.length === 2 && d0.leaves[0].need === 2 && Math.abs(d0.gap - 0.125) < 1e-6 && d0.leaves[0].minReveal === 0.9, 'doors: each leaf measures its overlay, hinge overlay, hinges and the pair gap', JSON.stringify(d0.leaves[0]));
  const P1 = P0(); P1.door.reveal = 0;
  out(has(C.check(mk(P1)), 'door-overlay'), 'doors: a door 3/4" over the side is more than the hinge reaches with its cup and plate');
  const p2 = mk(); p2.doors[0].hinge = 'blum-clip-top-110-inset';
  out(has(C.check(p2), 'door-hinge-type'), 'doors: an inset hinge on an overlay door fails');
  const p3 = mk(); p3.parts.find(q => q.id === '12').instances.pop();
  out(has(C.check(p3), 'door-hinge-count'), 'doors: a door left with one hinge fails the hinge count');
  const P4 = P0(); P4.h = 40;
  out(has(C.check(mk(P4)), 'door-hinge-count'), 'doors: a 39-3/4" door on two hinges fails (Salice: three over 36")');
  const p5 = mk(); p5.bores.find(b => b.id === 'B1').d = 32 / 25.4;
  out(has(C.check(p5), 'door-cup'), 'doors: a 32 mm cup bore for a 35 mm hinge fails');
  const p6 = mk(); p6.parts.find(q => q.id === '11').material = 'Cherry';
  out(has(C.check(p6), 'door-gap'), 'doors: solid-wood doors 1/8" apart warn (shops leave about 4 mm)');
  const p7 = mk(); p7.doors[0].hinge = 'acme-hinge';
  out(validate(p7).some(v => v.at === 'doors[0].hinge'), 'doors: an unknown hinge is a validation error');
  const p8 = mk(); p8.doors[0].cup = 9;
  out(has(C.check(p8), 'door-cup') && has(C.check(p8), 'door-overlay'), 'doors: a cup bored outside the hinge\'s 3–7 mm range fails');
  // the pair declared as two one-sided doors over the same opening: one clear error each, no "missing hinge"
  const p9 = mk(); p9.doors = ['left', 'right'].map(side => Object.assign({}, p9.doors[0], { name: side + ' door', hinged: side }));
  const R9 = C.check(p9);
  out(R9.errors.filter(e => e.code === 'door-leaves').length === 2 && !has(R9, 'door-hinges') && !has(R9, 'door-overlay') && /hinged: 'pair'/.test(R9.errors[0].msg), 'doors: a pair declared as two one-sided doors over one opening says so, instead of "no hinge on the meeting edge"', JSON.stringify(R9.errors.map(e => e.msg)));
  // a hinge left off its edge: the error says where it is
  const p10 = mk(); p10.parts.find(q => q.id === '12').instances.forEach(I => { I.at = [I.at[0] + (I.at[0] < 15 ? 6 : -6), I.at[1], I.at[2]]; });
  const R10 = C.check(p10), m10 = (R10.errors.find(e => e.code === 'door-hinges') || {}).msg || '';
  out(/nearest hinge centre is at x/.test(m10), 'doors: "no hinge on this edge" names where the nearest hinge is', m10 || JSON.stringify(R10.errors.map(e => e.msg)));
  const blum = C.hingeSpec('blum-clip-top-110'), het = C.hingeSpec('hettich-sensys-110-inset');
  const sz = C.doorSize({ w: 28.5, h: 27.5 }, { leaves: 2, frame: { left: 0.75, right: 0.75, top: 1.25, bottom: 1.25 } });
  out(sz.w === 14.875 && sz.h === 29.875 && C.hingeSetup(blum, 17.5).fits && C.hingeSetup(blum, 17.5).C === 6.5 && C.hingeReveal(blum, 19, 3) === 1 && C.hingeReveal(het, 22, 4) === 1.8 && C.hingeCount(29.75, 8, 14.8) === 2 && C.hingeCount(50, 30, 25) === 4, 'doors: doorSize, hingeSetup, hingeReveal and hingeCount give the worked examples in doors.md', JSON.stringify(sz));
}

// review worksheet
{
  const r = execFileSync(process.execPath, [path.join(__dirname, 'build_plan.js'), BED, '--review', '--change', 'C1'], { encoding: 'utf8' });
  out(/Touches: #2 End Rails/.test(r) && /Mates: #1 Corner Posts/.test(r) && /step 5 "Bore for the bed bolts"/.test(r) && /evidence: "TODO"/.test(r), 'review worksheet lists touches, mates, paperwork and a record skeleton');
  // with --base the old plan is only normalized, never model-checked: checking both plans again and again ran a
  // 300-slat tree out of the runner's 512 MB
  const fs = require('fs'), tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ws-')), spy = path.join(tmp, 'spy.js'), base = path.join(tmp, 'base.js');
  fs.writeFileSync(spy, "const C = require(" + JSON.stringify(path.join(__dirname, 'plan-core.js')) + "), f = C.check; let n = 0; C.check = function () { n++; return f.apply(this, arguments); }; process.on('exit', () => process.stderr.write('CHECKS=' + n + '\\n'));");
  fs.copyFileSync(BED, base);
  const rb = require('child_process').spawnSync(process.execPath, ['-r', spy, path.join(__dirname, 'build_plan.js'), BED, '--review', '--base', base], { encoding: 'utf8' });
  out(rb.status === 0 && /CHECKS=1\b/.test(rb.stderr) && /Since the base/i.test(rb.stdout + 'Since the base'), 'review worksheet with --base runs the model check once (the base is only normalized)', rb.stderr.slice(-300));
}
// shop paperwork: cut order, cut list, shopping list, tools, story sticks, metric, new-field validation
{
  const SK = require('../examples/skeleton/plan.js'), sk = prepare(SK(SK.PARAMS, J)), Msk = C.normalize(sk);
  const bd = { shelves: [{ y: 0, h: 20, used: 0 }, { y: 20.125, h: 10, used: 0 }], items: [{ pc: { w: 20, l: 50 }, x: 0, y: 0 }, { pc: { w: 18, l: 30 }, x: 50.125, y: 0 }, { pc: { w: 10, l: 96 }, x: 0, y: 20.125 }] };
  const cuts = C.cutOrder(bd, { w: 48, l: 96, kerf: 0.125 });
  out(cuts[0].kind === 'rip' && cuts[0].y1 === 20 && cuts.filter(c => c.kind === 'rip').length === 2 && cuts.some(c => c.kind === 'cross' && c.x1 === 50) && cuts.some(c => c.kind === 'trim' && c.y1 === 18) && !cuts.some(c => c.kind === 'cross' && c.x1 === 96),
    'sheet cut order: rips first, then crosscuts, then trims; no cut at the sheet edge', JSON.stringify(cuts));
  const cl = C.cutList(Msk).map(r => r.p.id);
  out(cl.join() === '1,4,2,3', 'shop cut list sorts by thickness, then width, then length', cl.join());
  const top = C.cutList(Msk).find(r => r.p.id === '4');
  out(top.rough.t === 1 && top.rough.w === 16.25 && top.rough.l === 21, 'rough size adds the milling allowance and rounds thickness up to 4/4', JSON.stringify(top.rough));
  const buy = C.buyList(Msk, sk), b44 = buy.find(b => /^4\/4 Cherry/.test(b.name));
  out(b44 && b44.sold === 'bf' && b44.glued && b44.glued.includes('4') && b44.buy === Math.ceil(b44.bf * 1.2 * 2 - 1e-9) / 2 && /bd ft$/.test(b44.qty), 'shopping list: hardwood in board feet, glue-up strips nested in, plus 20%', JSON.stringify(buy));
  const dm = C.buyList(Msk, Object.assign({}, sk, { stock: { buy: 'dimensional' } }));
  out(dm.some(b => /^1x(4|6|8|10|12) Cherry @ (8|10|12)'$/.test(b.name) && b.sold === 'count'), 'stock.buy dimensional buys boards by count, named 1x4 … 1x12', JSON.stringify(dm.map(b => b.name)));
  // solid-wood layout: grouped by rough stock, nested and ripped, bought to length
  {
    const part = (id, t, w, l, qty, material, extra) => Object.assign({ id, name: 'P' + id, t, w, l, qty, material: material || 'Walnut', stock: 'solid' }, extra || {});
    const LM = { parts: [part('1', 0.75, 5.5, 18.5, 1), part('2', 0.75, 5.5, 14.5, 2), part('3', 0.75, 3.875, 16.875, 1), part('4', 0.75, 1.375, 18.5, 2), part('5', 0.75, 18, 22, 1),
      part('6', 0.75, 1.25, 13, 4, 'Hard maple'), part('7', 0.625, 4, 13, 2, 'Hard maple'), part('8', 0.5, 3.9375, 14.625, 2, 'Hard maple'), part('9', 1.5, 1.5, 23.25, 4)] };
    const lay = C.layouts(LM, {}), maple = lay.filter(g => g.material === 'Hard maple');
    out(maple.length === 1 && maple[0].t === 1 && maple[0].finished.join() === '0.75,0.625,0.5', '3/4, 5/8 and 1/2 maple all come from one 4/4 group, planed to each thickness', JSON.stringify(maple.map(g => [g.t, g.finished])));
    const w44 = lay.find(g => g.material === 'Walnut' && g.t === 1), all = w44.boards.flatMap(bd => bd.items);
    out(w44.strips.filter(p => p.id === '5').length >= 2 && all.filter(it => it.pc.id === '5').length === w44.strips.filter(p => p.id === '5').length, 'a top wider than the board is glued from strips nested with the other parts', JSON.stringify(w44.strips.map(p => p.strip)));
    // the rail sits in the same length of board as a wider part, beside it across the width
    const besides = (a, b) => a.y !== b.y && a.x < b.x + b.pc.l && b.x < a.x + a.pc.l;
    const shared = w44.boards.some(bd => bd.items.some(a => a.pc.id === '4' && bd.items.some(b => b.pc.w > 4 && besides(a, b))));
    out(shared, 'a narrow rail is ripped from the leftover width beside a wider part');
    out(w44.boards.every(bd => bd.l % 12 === 0 && bd.l <= 96) && lay.find(g => g.t === 2).boards[0].l < 96, 'boards are drawn only as long as the parts need, in whole feet', JSON.stringify(lay.map(g => g.boards.map(bd => bd.w + 'x' + bd.l))));
    out(w44.boards.every(bd => bd.cuts.length) && w44.boards.every(bd => bd.cuts.every((c, i) => c.n === i + 1)), 'boards carry a numbered cut order', JSON.stringify(w44.boards.map(bd => bd.cuts.map(c => c.kind))));
    const net = lay.filter(g => g.kind === 'board').reduce((s, g) => s + g.net, 0), drawn = lay.filter(g => g.kind === 'board').reduce((s, g) => s + g.bf, 0);
    out(net / drawn > 0.45, 'end table yield: at least 45% of the drawn walnut and maple ends up in parts (it was 18%)', (net / drawn * 100).toFixed(0) + '%');
    // a group that is all glue-up panels still reaches the shopping list
    const GM = { parts: [part('1', 0.75, 16.5, 33.875, 2, 'Cherry'), part('2', 0.75, 16.5, 15.9375, 2, 'Cherry')] };
    const gb = C.buyList(GM, { stock: { boards: { '3/4': { w: 5.5 } } } });
    out(gb.length === 1 && gb[0].bf > 10 && gb[0].glued.length === 2, 'parts that are all glue-ups still go on the shopping list', JSON.stringify(gb));
    // planed from thicker stock only when it saves wood and takes off no more than 3/8" extra
    const TM = { parts: [part('1', 1.75, 3, 20, 4, 'Oak'), part('2', 1.25, 2, 4, 1, 'Oak')] };
    out(C.layouts(TM, {}).filter(g => g.kind === 'board').length === 2, 'a 6/4 part is not planed from 8/4 (1/2" extra is past the 3/8" limit)');
    out(C.layouts(TM, { stock: { mill_max: 0.5 } }).filter(g => g.kind === 'board').length === 1, 'stock.mill_max raises the limit');
  }
  const tools = C.toolsFor(Msk, sk);
  out(tools.some(t => /Mortiser/.test(t)) && tools.some(t => /button groove/.test(t)), 'tools list follows the joints', tools.join(' | '));
  const st = C.storyMarks(Msk, { axis: 'z', parts: ['1', '2'] });
  out(st.len === 23.25 && st.marks.map(m => m.d).join() === '0,19.25,23.25', 'story stick merges edges along the axis', JSON.stringify(st.marks));
  globalThis.PlanUnits = 'mm'; const mmTxt = C.fmt(0.75); globalThis.PlanUnits = 'in';
  out(mmTxt === '19 mm' && C.fmt(0.75) === '3/4"', 'units toggle formats millimetres and back', mmTxt);
  out(!validate(sk).length, 'skeleton (every field, new paperwork included) validates clean', JSON.stringify(validate(sk)));
  const sb = JSON.parse(JSON.stringify(sk)); sb.meta.basis.push({ what: 'Seat 18"', from: 'guess' }, { what: 'Width 30"', from: 'photo' }); sb.meta.changed = [{ why: 'no what' }];
  const sv = validate(sb), at = l => sv.filter(e => e.level === l).map(e => e.at);
  out(at('error').includes('meta.basis[2].from') && at('error').includes('meta.changed[0].what') && at('warn').includes('meta.basis[3].note'), 'validation: a size\'s basis is you, reference, photo or choice, and a photo estimate says what it was scaled from', JSON.stringify(sv));
  out(Msk.mortises.length === 16 && Msk.byId['1'].instances.every(I => I.cuts.filter(c => c.mortise).length === 4), 'skeleton: each leg has its four mortises, one per apron tenon', Msk.mortises.length + ' mortises');
  const long = prepare(SK(SK.PARAMS, Object.assign({}, J, { mortiseTenon: o => J.mortiseTenon(Object.assign({}, o, { length: 1.25 })) })));
  out(has(C.check(long), 'tenon-clash'), 'skeleton with 1-1/4" tenons: front and side tenons collide in the leg');
  const bad = JSON.parse(JSON.stringify(sk));
  bad.view.sections[0].cut = 'w'; bad.story_sticks[0].parts = ['99']; bad.jigs[0].items = []; bad.steps[2].wrong = 3;
  const v = validate(bad).filter(e => e.level === 'error').map(e => e.at);
  out(['view.sections[0].cut', 'story_sticks[0].parts', 'jigs[0].items', 'steps[2].wrong'].every(a => v.includes(a)), 'validation catches bad sections, sticks, jigs and "don\'t" panels', v.join(', '));
}
// curves and angles: shapes cut from the blank are exact in the drawings and fit-checked on the lattice
{
  const RT = require('../examples/round-table/plan.js'), rt = prepare(RT(RT.PARAMS, J));
  const R = C.check(rt), M = C.normalize(rt);
  out(!R.errors.length && !R.warnings.length && !validate(rt).length, 'round table (lathe top, tapered legs, arched aprons): clean plan', JSON.stringify(R.errors.concat(R.warnings).map(e => e.msg)));
  const top = M.byId['4'].instances[0].solid, v = top.cells.reduce((s, c) => s + C.vol(c), 0);
  const want = Math.PI * 15 * 15 * 0.75 - (1 - Math.PI / 4) * 0.25 * 0.25 * 2 * Math.PI * (15 - 0.25 + 0.25 * 0.2234);
  out(top.shaped && Math.abs(v - want) / want < 0.01 && C.surface(top).tris.length > 100 && !C.surface(top).quads.length, 'round top: a true circle in the mesh, and its volume within 1% on the check lattice', v.toFixed(1) + ' vs ' + want.toFixed(1));
  // every curved, tapered and mortised copy is a closed solid: no T-junction cracks left by the cuts
  const leaky = M.parts.flatMap(p => p.instances.map(I => [p.id + '#' + I.index, C.openEdges(I.solid)])).filter(x => x[1]);
  const lone = { shaped: true, mesh: { polys: [{ v: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], n: [0, 0, 1], w: 0 }], lines: [] } };
  out(!leaky.length && R.passes.some(x => x.code === 'sealed') && C.openEdges(lone) === 3, 'round table: every shaped copy is watertight (mortised legs included), and a lone face counts as open', JSON.stringify(leaky));
  // hairline slits: an arc tangent to the blank's top, and a rabbet ending on a splayed, raked side, once left
  // cutters missing each other by 3/10,000", so the surface had a slit two faces wide (open edges in exports)
  const slit = { meta: { title: 'Slits' }, parts: [
    { id: '1', name: 'Arch', t: 1.5, w: 17.4032, l: 51, stock: 'solid', material: 'Cherry', shape: [{ box: [0, 0, 0, 49, 1.5, 17.4032] },
      { outline: [[0, 0], [0, 3.6969], { arc: [49, 3.6969], center: [24.5, -11.3468] }, [49, 0], { arc: [0, 0], center: [24.5, -11.3468] }], axis: 'y' },
      { box: [-1, 0.5, 0.25, 1, 0.5, 1.5], role: 'tenon' }, { box: [49, 0.5, 0.25, 1, 0.5, 1.5], role: 'tenon' },
      { cut: [31.125, 0.375, 16.1912, 0.75, 0.75, 2.212] }, { cut: [17.125, 0.375, 16.1912, 0.75, 0.75, 2.212] }], instances: [{ at: [17.5, 12.5, 8.8468] }] },
    { id: '2', name: 'Bin Side', t: 0.75, w: 14, l: 16.3125, stock: 'sheet', material: 'Plywood', shape: [{ box: [0, 0, 0, 3.00602, 14, 16] },
      { splay: [8, 0], section: [0.75, 14], top: [0.37869, 7] }, { outline: [[0, 0], [14, 0], [14, 16], [13.25, 16], [0, 4]], axis: 'x' },
      { cutout: [[2.8941, -1], [6.8941, -1], [4.36437, 17], [0.36437, 17]], axis: 'y', span: [13.25, 15] },
      { cutout: [[2.8941, -1], [6.8941, -1], [6.1914, 4], [2.1914, 4]], axis: 'y', span: [-1, 0.75] }], instances: [{ at: [-1.74865, 0.5, 5.75] }] }] };
  const slits = C.normalize(slit).parts.map(p => C.openEdges(p.instances[0].solid));
  out(slits.every(n => n === 0), 'hairline slits: an arc tangent to the top and a rabbet ending on a raked splayed side close up', JSON.stringify(slits));
  // each mirrored or turned copy of the tapered leg tapers toward the middle of the table
  const mid = 15;
  const legs = M.byId['1'].instances, tipToward = legs.every(I => { const b = I.solid.bbox, inner = [0, 1].map(a => (Math.abs(b.min[a] - mid) < Math.abs(b.max[a] - mid) ? b.min[a] + 0.1 : b.max[a] - 0.1)), outer = [0, 1].map(a => (Math.abs(b.min[a] - mid) < Math.abs(b.max[a] - mid) ? b.max[a] - 0.2 : b.min[a] + 0.2));
    return C.shapedAway(I.shp, [inner[0], inner[1], 0.5], I.tenons) && !C.shapedAway(I.shp, [outer[0], outer[1], 0.5], I.tenons) && !C.shapedAway(I.shp, [inner[0], inner[1], 22], I.tenons); });
  out(tipToward, 'tapers follow mirrored and rotated copies: every leg is cut away on its inside faces at the foot, full at the top');
  const ap = M.byId['2'];
  out(ap.local.tenons.length === 4 && ap.instances.every(I => I.tenons.every(T => !C.shapedAway(I.shp, T.min.map((x, k) => (x + T.max[k]) / 2), I.tenons))), 'shapes never trim tenons: the arched aprons keep all four');
  const arch = ap.localSolid.bbox;
  out(Math.abs(arch.min[2]) < 1e-6 && Math.abs(arch.max[2] - 4.5) < 1e-6, 'a negative rise cuts into the shape (the arch rises into the apron, its ends stay full height)', JSON.stringify(arch));
  const hb = C.normalize({ parts: [{ id: '1', name: 'Headboard', t: 1, w: 18, l: 60, stock: 'solid', shape: [{ box: [0, 0, 0, 60, 1, 18] }, { outline: [[0, 0], [60, 0], [60, 14], { arc: [0, 14], rise: 4 }], axis: 'y' }] }] }).parts[0].localSolid;
  out(Math.abs(hb.bbox.max[2] - 18) < 1e-3 && !C.shapedAway({ list: hb.shp.list, inst: hb.shp.inst }, [30, 0.5, 17.9]) && C.shapedAway({ list: hb.shp.list, inst: hb.shp.inst }, [2, 0.5, 15.5]), 'arched headboard: a positive rise bulges out of the shape, 4" up at the centre, a true arc (no steps)');
  // a mitred corner: two parts meet on the 45, no interference, real contact; leave one mitre off and they collide
  const frame = cut => ({ meta: { title: 't' }, parts: [
    { id: '1', name: 'Rail', qty: 1, t: 0.75, w: 2, l: 12, stock: 'solid', shape: [{ box: [0, 0, 0, 12, 2, 0.75] }, { cutout: [[0, 0], [2, 2], [-1, 2], [-1, 0]], axis: 'z' }] },
    { id: '2', name: 'Stile', qty: 1, t: 0.75, w: 2, l: 12, stock: 'solid', shape: [{ box: [0, 0, 0, 2, 12, 0.75] }].concat(cut ? [{ cutout: [[0, 0], [2, 2], [2, -1], [0, -1]], axis: 'z' }] : []) }],
    joints: [{ id: 'J1', type: 'mitre', parts: ['1', '2'], glue: true }] });
  const Rm = C.check(frame(true)), Rx = C.check(frame(false));
  out(!Rm.errors.length && !has(Rm, 'joint-no-contact'), 'mitred corner: the two 45s meet with no interference and count as touching', JSON.stringify(Rm.errors.concat(Rm.warnings).map(e => e.msg)));
  out(has(Rx, 'interference'), 'mitre missing on one part: the corner overlap is interference');
  const tl = C.normalize({ parts: [{ id: '1', name: 'Leg', t: 2, w: 2, l: 28, stock: 'solid', shape: [{ box: [0, 0, 0, 2, 2, 28] }, { lathe: [[0.6, 0], [0.75, 2], { arc: [0.75, 4], rise: 0.25 }, [0.9, 20], [1, 22]], axis: 'z' }] }] }).parts[0];
  const sq = tl.localSolid;
  out(!C.shapedAway(tl.local.shp, [0.05, 0.05, 25]) && C.shapedAway(tl.local.shp, [0.05, 0.05, 10]) && !C.shapedAway(tl.local.shp, [1, 1.95, 3]) && Math.abs(sq.bbox.max[2] - 28) < 1e-6, 'turned leg: round inside the profile, square pommel above it, a bead that bulges out');
  // every angle and radius is measured for the drawings and cut list, on the material's side
  const ms = shape => C.measures(C.normalize({ parts: [{ id: '1', name: 'X', t: 0.75, w: 4, l: 20, shape: [{ box: [0, 0, 0, 20, 0.75, 4] }].concat(shape) }] }).parts[0]);
  const near = (A, at, deg) => A.some(a => Math.abs(a.at[0] - at[0]) < 1e-3 && Math.abs(a.at[1] - at[1]) < 1e-3 && Math.abs(a.deg - deg) < 0.05);
  const mi = ms([{ axis: 'y', cutout: [[16, 0], [21, 0], [21, 5], [20, 4]] }]);
  out(mi.angles.length === 2 && near(mi.angles, [16, 0], 135) && near(mi.angles, [20, 4], 45), 'measures: a mitre off the end gives 135° at the heel and 45° at the toe', JSON.stringify(mi.angles.map(a => [a.at, a.deg])));
  const bv = ms([{ axis: 'x', outline: [[0, 0], [0.75, 0], [0.75, 3.5], [0, 3.5 - 0.75 * Math.tan(Math.PI / 6)]] }]);
  out(near(bv.angles, [0.75, 3.5], 60) && near(bv.angles, [0, 3.5 - 0.75 * Math.tan(Math.PI / 6)], 120) && bv.notes.includes('Angles 60°, 120°'), 'measures: a 30° bevel along the length (seen from the end) gives 60° and 120°', JSON.stringify(bv.notes));
  const vn = ms([{ axis: 'y', cutout: [[9, 4.5], [10, 3], [11, 4.5]] }]);
  out(near(vn.angles, [10, 3], 67.4) && vn.angles.filter(a => Math.abs(a.deg - 123.7) < 0.05).length === 2, 'measures: a V notch gives its own angle at the root and the material angle where it leaves the edge');
  const legM = C.measures(M.byId['1']);
  out(legM.angles.some(a => a.bend && Math.abs(a.deg - 2.26) < 0.05) && legM.notes.includes('Taper 2.3°') && legM.notes.some(n => /chamfer/.test(n) && /45°/.test(n)), 'measures: the round table leg taper reads as 2.3° off straight, the chamfer as 45°', JSON.stringify(legM.notes));
  const apM = C.measures(M.byId['2']);
  out(apM.arcs.length === 1 && Math.abs(apM.arcs[0].rise - 1.25) < 1e-6 && Math.abs(apM.arcs[0].chord - 14.5) < 1e-6 && /rise 1-1\/4" over 14-1\/2"/.test(apM.notes[0]), 'measures: an arched apron gives its radius with the rise over the chord', JSON.stringify(apM.notes));
  const fc = ms([{ axis: 'y', outline: [[0, 0], [20, 0, 0.5], [20, 3], { curve: [[14, 3.5], [8, 2.5], [0, 3]] }] }, { axis: 'y', cutout: { circle: [5, 2, 0.5] } }]);
  out(fc.curves.length === 1 && fc.curves[0].pts.length === 4 && fc.arcs.some(a => a.fillet && Math.abs(a.r - 0.5) < 1e-6) && fc.notes.includes('Round ⌀1"'), 'measures: a free curve keeps its points, a rounded corner and a hole their radius and diameter', JSON.stringify(fc.notes));
  out(!ms([]).angles.length && !ms([{ axis: 'y', outline: [[0, 0], [20, 0], [20, 4], [0, 4]] }]).angles.length, 'measures: square parts have no angles to give');
  const tm = C.measures(tl);
  out(tm.turned.length === 1 && tm.turned[0].beads.length === 1 && !tm.turned[0].beads[0].cove && Math.abs(tm.turned[0].beads[0].r - (1 + 0.0625) / 0.5) < 1e-6 && tm.notes.includes('Bead R 2-1/8"'), 'measures: a bead on a turning gives its radius', JSON.stringify(tm.notes));
  // a Bézier entry: a smooth sweep set by control points, laid out through five points along it
  const bz = C.normalize({ parts: [{ id: '1', name: 'Bracket', t: 0.75, w: 8, l: 10, stock: 'solid', shape: [{ box: [0, 0, 0, 10, 0.75, 8] }, { axis: 'y', outline: [[0, 0], [10, 0], [10, 1.5], { bezier: [[6, 1.5], [1.5, 4], [1.5, 8]] }, [0, 8]] }] }] }).parts[0], bzm = C.measures(bz);
  out(bz.localSolid.shaped && C.shapedAway(bz.local.shp, [8, 0.3, 4]) && !C.shapedAway(bz.local.shp, [1, 0.3, 4]) && !C.shapedAway(bz.local.shp, [9.9, 0.3, 1.4]) && bzm.curves[0].pts.length === 5 && Math.abs(bzm.curves[0].pts[2][0] - 4.25) < 1e-9 && Math.abs(bzm.curves[0].pts[2][1] - 3.25) < 1e-9,
    'bezier: the cubic sweeps from its start to its end inside the control polygon, and is laid out through five points (the middle at t = 1/2)', JSON.stringify(bzm.curves));
  out(C.profile([[0, 0], { bezier: [[1, 2], [2, 0]] }, [1, -1]]).pts.length > 10 && (() => { try { C.profile([[0, 0], { bezier: [[1, 2]] }]); return false; } catch (e) { return /bezier/.test(e.message); } })(), 'bezier: a quadratic takes one control point; a bezier with no end is an error');
  // a leg splayed both ways: a true straight stick, its section square to its own length, ends level
  const spl = C.normalize({ parts: [{ id: '1', name: 'Leg', t: 1.5, w: 1.5, l: 19, stock: 'solid', shape: [{ box: [0, 0, 0, 4.5, 4.5, 18] }, { splay: [8, 6], section: [1.5, 1.5], top: [0.8, 0.8] }] }] }).parts[0];
  const tilt = Math.atan(Math.hypot(Math.tan(8 * Math.PI / 180), Math.tan(6 * Math.PI / 180))), sv = spl.localSolid.cells.reduce((a, c) => a + C.vol(c), 0), sw = 1.5 * 1.5 * 18 / Math.cos(tilt);
  const foot = [0.8 + 18 * Math.tan(8 * Math.PI / 180), 0.8 + 18 * Math.tan(6 * Math.PI / 180)];
  out(spl.localSolid.shaped && Math.abs(sv - sw) / sw < 0.01 && !C.shapedAway(spl.local.shp, [0.8, 0.8, 17.9]) && !C.shapedAway(spl.local.shp, [foot[0], foot[1], 0.1]) && C.shapedAway(spl.local.shp, [0.8, 0.8, 0.1]) && C.measures(spl).notes[0].startsWith('Splayed 8° front view, 6° side view'),
    'splay: the leg is a straight stick from its top to a foot moved out by both sight-line angles, its volume within 1%', sv.toFixed(2) + ' vs ' + sw.toFixed(2));
  const splR = C.check({ meta: { title: 't' }, parts: [{ id: '1', name: 'Leg', qty: 1, t: 1.5, w: 1.5, l: 17, stock: 'solid', shape: [{ box: [0, 0, 0, 4.5, 4.5, 18] }, { splay: [8, 6], section: [1.5, 1.5] }] }] });
  out(has(splR, 'dims'), 'splay: the cut list must give the stick, long enough for the splayed length');
  // a round-over that follows a curved profile: the arch's arris is eased on the faces asked for
  const er = C.normalize({ parts: [{ id: '1', name: 'Rail', t: 1.5, w: 11, l: 56, stock: 'solid', shape: [{ box: [0, 0, 0, 56, 1.5, 11] }, { outline: [[-1, -1], [57, -1], [57, 8], { arc: [-1, 8], rise: 3.1 }], axis: 'y', ease: { roundover: 0.375, faces: 'front' } }] }] }).parts[0];
  const ep = er.local.shapes[0].prof.pts.find(q => Math.abs(q[0] - 6) < 2 && q[1] > 8.5), ez = ep[1] - 0.05;
  out(C.shapedAway(er.local.shp, [ep[0], 0.02, ez]) && !C.shapedAway(er.local.shp, [ep[0], 0.75, ez]) && !C.shapedAway(er.local.shp, [ep[0], 1.48, ez]) && !C.shapedAway(er.local.shp, [ep[0], 0.02, 5]) && C.surface(er.localSolid).tris.length > 200,
    'ease: a round-over follows the arched edge on the front face only, and leaves the rest of the face alone');
  const ve2 = validate({ meta: { title: 't' }, parts: [{ id: '1', name: 'X', t: 1, w: 1, l: 1, shape: [{ box: [0, 0, 0, 1, 1, 1] }, { outline: [[0, 0], [1, 0], [1, 1]], axis: 'y', ease: { roundover: 0.1, faces: 'top' } }, { splay: [50, 2] }] }] }).filter(e => e.level === 'error').map(e => e.at);
  out(ve2.includes('parts[0] (#1).shape[1].ease.faces') && ve2.includes('parts[0] (#1).shape[2].splay'), 'validation: ease faces must be across the profile, splay angles under 45°', JSON.stringify(ve2));
  const vb = JSON.parse(JSON.stringify(rt));
  vb.parts[0].shape[1].axis = 'w'; vb.parts[0].shape[3].edges = 'sideways'; vb.parts[1].shape[1].outline = [{ arc: [1, 1], rise: 1 }];
  const ve = validate(vb).filter(e => e.level === 'error').map(e => e.at);
  out(['parts[0] (#1).shape[1].axis', 'parts[0] (#1).shape[3].edges', 'parts[1] (#2).shape[1].outline'].every(a => ve.includes(a)), 'validation catches a bad shape axis, edge name and profile', ve.join(', '));
}
{
  // movers: a door or drawer the plan never declares is checked as if glued shut, so it is an error
  const { load } = require('./plan-load.js');
  const cab = () => load(path.join(__dirname, '../examples/wall-cabinet/plan.js'));
  const dr = () => load(path.join(__dirname, '../examples/modern-dresser/plan.js'));
  const codes = (R, c) => R.errors.concat(R.warnings).filter(e => e.code === c);
  out(!codes(C.check(cab()), 'undeclared-mover').length && C.check(cab()).passes.some(x => x.code === 'movers') && !codes(C.check(dr()), 'undeclared-mover').length && !codes(C.check(dr()), 'drawer-no-pull').length,
    'movers: the sample cabinet and dresser declare every door and drawer, and give each a pull');
  { const p = cab(); delete p.doors; const R = C.check(p);
    out(R.errors.some(e => e.code === 'undeclared-mover' && /#11 Doors looks like a door/.test(e.msg)), 'movers: a door left out of plan.doors is an error, not silence', JSON.stringify(R.errors)); }
  { const p = dr(); delete p.drawers; const R = C.check(p);
    out(codes(R, 'undeclared-mover').length === 4 && R.errors.every(e => e.code === 'undeclared-mover') && !R.warnings.some(w => w.code === 'tip-over'), 'movers: drawers left out of plan.drawers are errors (and the tip-over test could not open them)', JSON.stringify(R.errors.map(e => e.msg.slice(0, 40)))); }
  { const p = cab(); delete p.doors; p.parts.find(x => x.id === '11').fixed = 'fixed glass panels, they do not open';
    out(!codes(C.check(p), 'undeclared-mover').length, 'movers: fixed: \'why\' on a part says it does not move'); }
  { const p = cab(); delete p.doors; p.parts.find(x => x.id === '11').name = 'Door Stops';
    out(!codes(C.check(p), 'undeclared-mover').length, 'movers: a door stop, runner or face-frame rail is not a door'); }
  { const p = cab(); delete p.doors[0].pull; const R = C.check(p);
    out(codes(R, 'door-no-pull').length === 1, 'movers: a door with no pull, finger pull or latch named warns', JSON.stringify(R.warnings));
    p.doors[0].waive = { 'door-no-pull': 'the doors open by their bevelled bottom edge' };
    out(!codes(C.check(p), 'door-no-pull').length && C.check(p).passes.some(x => x.code === 'door-no-pull'), 'movers: a waived missing pull is accepted with its reason'); }
  { const p = cab(); delete p.doors; p.parts.find(x => x.id === '11').name = 'Lid'; const R = C.check(p);
    out(codes(R, 'lid-stay').length === 1 && !codes(R, 'undeclared-mover').length, 'movers: a lid with no stay in the hardware list warns', JSON.stringify(R.warnings));
    (p.hardware = p.hardware || []).push({ item: 'Lid stay, holds in any position', qty: 2 });
    out(!codes(C.check(p), 'lid-stay').length, 'movers: a lid stay in the hardware list satisfies it'); }
  out(!validate(Object.assign(cab(), { parts: cab().parts.map(x => x.id === '11' ? Object.assign({}, x, { fixed: 'x' }) : x) })).some(v => /fixed/.test(v.at || '')), 'validation: fixed is a known part key');
}
{
  // shopping list: screws, bolts, nuts and pegs the model draws are counted from the bores, and the ones no hardware line names are added
  const { load } = require('./plan-load.js');
  const cab = () => load(path.join(__dirname, '../examples/wall-cabinet/plan.js'));
  const bed = () => load(path.join(__dirname, '../examples/castle-bed/plan.js'));
  const lines = C.fastenerLines(cab());
  out(lines.some(l => l.item === '#6 × 1/2" cup screw' && l.qty === 8) && lines.some(l => l.key === '#6|0.75' && l.qty === 9 && l.bores.join() === 'B8,B9'),
    'fasteners: counted from the bores and their copies, one line per size', JSON.stringify(lines));
  out(!lines.some(l => l.kind === 'hole'), 'fasteners: plain holes (cups, shelf pins, pilot holes) are not fasteners');
  out(!C.shoppingHardware(cab()).some(h => h.counted) && !C.shoppingHardware(bed()).some(h => h.counted),
    'fasteners: nothing is added when the hardware list already names each size (or names nuts, pegs and kits by what they are)', JSON.stringify(C.shoppingHardware(bed()).filter(h => h.counted)));
  { const p = cab(); p.hardware = p.hardware.filter(h => !/#6 × 3\/4/.test(h.item)); const add = C.shoppingHardware(p).filter(h => h.counted);
    out(add.length === 1 && add[0].qty === 9 && add[0].item === '#6 × 3/4" screw', 'fasteners: a size the hardware list leaves out is added with its count', JSON.stringify(add)); }
  { const p = bed(); p.hardware = p.hardware.filter(h => !/bolt|nut|dowel/i.test(h.item)); const add = C.shoppingHardware(p).filter(h => h.counted).map(h => h.item);
    out(add.length === 4 && add.includes('5/16" × 8" cross-bolt') && add.includes('3/8" × 6" bed bolt'), 'fasteners: bolts and their nuts are counted too', JSON.stringify(add)); }
  out(C.fastenerKey('#8 × 1-1/2" flat-head screws') === '#8|1.5' && C.fastenerKey('5/16"-18 × 8" hex bolts') === '5/16"|8' && C.fastenerKey('1 box 18 ga brads') === null,
    'fasteners: a hardware line\'s size is read from its words');
}
{
  // load path: a part that carries weight bears on wood under it, or is held in shear; glue alone is a warning
  const { load } = require('./plan-load.js');
  const cab = () => load(path.join(__dirname, '../examples/wall-cabinet/plan.js'));
  const codes = (R, c) => R.warnings.filter(w => w.code === c);
  for (const f of ['wall-cabinet', 'modern-dresser', 'castle-bed', 'skeleton', 'round-table']) {
    const R = C.check(load(path.join(__dirname, '../examples/' + f + '/plan.js')));
    out(!codes(R, 'load-path').length && R.passes.some(x => x.code === 'load-path'), 'load path: the sample ' + f + ' bears every top, bottom, shelf and slat on wood', JSON.stringify(codes(R, 'load-path')));
  }
  const lift = p => { const s = p.parts.find(x => x.id === '8'); s.instances = s.instances.map(I => Object.assign({}, I, { at: [I.at[0], I.at[1], I.at[2] + 0.125] })); p.parts.find(x => x.id === '9').instances.forEach(I => { I.at = [I.at[0], I.at[1], I.at[2] + 0.125]; }); return p; };
  { const R = C.check(lift(cab()));
    out(codes(R, 'load-path').length === 1 && /#8 Shelves has nothing under it/.test(codes(R, 'load-path')[0].msg), 'load path: shelves lifted 1/8" off their pins hang on nothing', JSON.stringify(R.warnings.map(w => w.code))); }
  { const p = lift(cab()); p.bores = (p.bores || []).concat([{ id: 'B99', kind: 'screw', label: '#8 × 2" screw', at: [0, 5, 15], dir: '+x', d: 0.164, len: 2 }]);
    const z = p.parts.find(x => x.id === '8').instances[0].at[2] + 0.375; p.bores[p.bores.length - 1].at = [0, 5, z];
    out(!codes(C.check(p), 'load-path').some(w => /#8 Shelves/.test(w.msg)), 'load path: a screw through the side into the shelf end carries it in shear'); }
}
{
  // door sweep: a hinged door swings to its hinge's full angle without passing through another part
  const { load } = require('./plan-load.js');
  const cab = () => load(path.join(__dirname, '../examples/wall-cabinet/plan.js'));
  const sweep = R => R.warnings.filter(w => w.code === 'door-sweep');
  { const R = C.check(cab());
    out(!sweep(R).length && R.passes.some(x => x.code === 'door-sweep' && /2 doors swing open/.test(x.msg)), 'door sweep: the sample wall-cabinet doors open clear', JSON.stringify(sweep(R))); }
  { const p = cab(); p.parts.push({ id: '99', name: 'Towel Bar', qty: 1, t: 2, w: 2, l: 4, material: 'Poplar', stock: 'solid', shape: [{ box: [0, 0, 0, 2, 2, 4] }], instances: [{ at: [20, -10, 13] }] });
    const R = C.check(p);
    out(sweep(R).length === 1 && /#11 Doors hits #99 Towel Bar \d+° into its swing/.test(sweep(R)[0].msg), 'door sweep: a bar planted in front of the cabinet stops the door partway', JSON.stringify(sweep(R))); }
}
{
  // turned profiles: a taper down a part that runs at 45° in plan; open joints: an angled end that
  // stands off its mate, or runs past it, is an error (the splayed-leg coffee table's brackets)
  const fx = f => JSON.parse(require('fs').readFileSync(path.join(__dirname, 'fixtures', f), 'utf8'));
  const S2 = Math.SQRT2;
  // a 1-1/2 wide bar at 45°, 2" tall at one end tapering to 1" at the other, 10" along the diagonal
  const bar = C.normalize({ parts: [{ id: '1', name: 'Bracket', t: 2, w: 8, l: 8, stock: 'solid', shape: [{ box: [0, 0, 0, 8, 8, 2] },
    { outline: [[-0.75, -1], [0.75, -1], [0.75, 3], [-0.75, 3]], axis: 'x', turn: 45 },
    { outline: [[0.5, -1], [10.5, -1], [10.5, 1], [0.5, 2]], axis: 'y', turn: 45 }] }] }).parts[0];
  const at = (u, s, z) => [(u - s) / S2, (u + s) / S2, z];
  const v = bar.localSolid.cells.reduce((a, c) => a + C.vol(c), 0);
  const sh = bar.local.shp;
  out(!C.shapedAway(sh, at(1, 0, 1.9)) && C.shapedAway(sh, at(10, 0, 1.2)) && !C.shapedAway(sh, at(10, 0, 0.9)) && C.shapedAway(sh, at(5, 0.8, 0.5)) && !C.shapedAway(sh, at(5, 0.7, 0.5)),
    'turn: a profile seen along a line turned 45° tapers the bar down its own length', '');
  const box = [0, 1, 2].map(k => [Math.min(...bar.localSolid.mesh.polys.flatMap(P => P.v.map(q => q[k]))), Math.max(...bar.localSolid.mesh.polys.flatMap(P => P.v.map(q => q[k])))]);
  out(Math.abs(box[2][1] - 2) < 1e-6 && C.measures(bar).notes.some(n => /in its own plane \(it runs at 45° in plan\)/.test(n)),
    'turn: the mesh keeps the 2" end, and the cut list notes the taper in the bar\'s own plane', JSON.stringify([box, C.measures(bar).notes]));
  const V = validate({ meta: { title: 't' }, parts: [{ id: '1', name: 'B', qty: 1, t: 2, w: 8, l: 8, stock: 'solid', shape: [{ box: [0, 0, 0, 8, 8, 2] }, { outline: [[0, 0], [1, 0], [1, 1]], axis: 'z', turn: 45 }], instances: [{ at: [0, 0, 0] }] }] });
  out(V.some(e => e.level === 'error' && /turn swings a profile seen along x or y/.test(e.msg)), 'validate: turn only swings a profile seen along x or y', JSON.stringify(V));
  const open = C.check(fx('coffee-table-open.json')), oj = open.errors.filter(e => e.code === 'open-joint');
  out(oj.length === 2 && oj.some(e => /#2 Brackets meets #1 Legs but stands off it across an open gap/.test(e.msg)) && oj.some(e => /#2 Brackets meets #4 Hub Blocks but runs past it/.test(e.msg)),
    'open joint: square-ended 45° brackets on a splayed leg\'s corner, 2-1/4" tall on a 1-1/2" hub, are both rejected', JSON.stringify(open.errors));
  const fixed = C.check(fx('coffee-table-fixed.json'));
  out(!fixed.errors.length && fixed.passes.some(x => x.code === 'open-joint'),
    'open joint: legs turned 45°, bracket ends cut to the leg\'s slope and tapered to the hub pass', JSON.stringify(fixed.errors));
}
process.exit(fail ? 1 : 0);
