/* plan-core.js — shared geometry, formatting, packing and model checks for woodworking plans.
 * Runs in the browser (inlined into the plan page, exposes window.PlanCore) and in Node
 * (require('./plan-core.js')). One copy of the logic, so the page and the CLI never disagree.
 *
 * World axes: x = width (left to right), y = depth (front to back), z = height (up). Inches.
 */
(function (root) {
  'use strict';
  const EPS = 1e-6;

  // ---------- lengths and fractions ----------
  function parseLen(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return v;
    let s = String(v).trim().replace(/["”″]|in$/g, '').trim();
    if (/mm$/.test(s)) return parseFloat(s) / 25.4;
    if (/cm$/.test(s)) return parseFloat(s) / 2.54;
    let neg = s.startsWith('-') ? (s = s.slice(1), -1) : 1;
    // a whole number and a fraction need a space or hyphen between them, so 13/16 is 13/16, not 1-3/16
    const m = s.match(/^(?:(\d+(?:\.\d+)?)(?:[\s-]+(\d+)\/(\d+))?|(\d+)\/(\d+))$/);
    if (!m) { const f = parseFloat(s); if (isNaN(f)) throw new Error('Bad length: ' + v); return neg * f; }
    const whole = m[1] ? parseFloat(m[1]) : 0;
    const frac = m[2] ? parseInt(m[2], 10) / parseInt(m[3], 10) : m[4] ? parseInt(m[4], 10) / parseInt(m[5], 10) : 0;
    return neg * (whole + frac);
  }

  function gcd(a, b) { return b ? gcd(b, a % b) : a; }
  // -> {neg, whole, num, den} rounded to 1/denom
  function fracParts(x, denom) {
    denom = denom || 32;
    const neg = x < 0; x = Math.abs(x);
    let n = Math.round(x * denom), whole = Math.floor(n / denom), num = n - whole * denom, den = denom;
    if (num) { const g = gcd(num, den); num /= g; den /= g; }
    return { neg, whole, num, den, exact: Math.abs(n / denom - x) < 1e-4 };
  }
  // metric: the page sets PlanUnits = 'mm' (units toggle); checks and scripts always run in inches
  const metric = opts => opts.metric !== false && root.PlanUnits === 'mm';
  function mm(x) { const v = Math.round(x * 25.4 * 2) / 2; return (v % 1 ? v.toFixed(1) : String(v)); }
  // plain text: 23-3/4"
  function fmt(x, opts) {
    opts = opts || {};
    if (x == null) return '';
    if (metric(opts)) return mm(x) + (opts.unit === false ? '' : ' mm');
    const p = fracParts(x, opts.denom);
    let s = (p.neg ? '-' : '') + (p.whole || !p.num ? p.whole : '') + (p.num ? (p.whole ? '-' : '') + p.num + '/' + p.den : '');
    return s + (opts.unit === false ? '' : '"');
  }
  // html: 23<sup>3</sup>⁄<sub>4</sub>"  (magazine-style stacked fraction)
  function fmtHTML(x, opts) {
    opts = opts || {};
    if (x == null) return '';
    if (metric(opts)) return mm(x) + (opts.unit === false ? '' : '<span class="mmu"> mm</span>');
    const p = fracParts(x, opts.denom);
    let s = (p.neg ? '−' : '') + (p.whole || !p.num ? p.whole : '');
    if (p.num) s += '<span class="fr"><sup>' + p.num + '</sup>⁄<sub>' + p.den + '</sub></span>';
    return s + (opts.unit === false ? '' : '"');
  }

  // ---------- boxes ----------
  // box arrays are [x, y, z, dx, dy, dz]; aabb objects are {min:[3], max:[3]}
  const toAABB = b => ({ min: [b[0], b[1], b[2]], max: [b[0] + b[3], b[1] + b[4], b[2] + b[5]] });
  function rotPt(p, rot) {
    const r = ((rot || 0) % 360 + 360) % 360;
    const [x, y, z] = p;
    if (r === 0) return [x, y, z];
    if (r === 90) return [-y, x, z];
    if (r === 180) return [-x, -y, z];
    if (r === 270) return [y, -x, z];
    throw new Error('rot must be a multiple of 90, got ' + rot);
  }
  function xformAABB(a, inst) {
    const at = inst.at || [0, 0, 0];
    const xs = [], ys = [], zs = [];
    for (const cx of [a.min[0], a.max[0]]) for (const cy of [a.min[1], a.max[1]]) {
      let p = [cx, cy, 0];
      if (inst.mirror === 'x') p[0] = -p[0];
      if (inst.mirror === 'y') p[1] = -p[1];
      p = rotPt(p, inst.rot);
      xs.push(p[0]); ys.push(p[1]);
    }
    zs.push(a.min[2], a.max[2]);
    const r = v => Math.round(v * 1e6) / 1e6;
    return {
      min: [r(Math.min(...xs) + at[0]), r(Math.min(...ys) + at[1]), r(Math.min(...zs) + at[2])],
      max: [r(Math.max(...xs) + at[0]), r(Math.max(...ys) + at[1]), r(Math.max(...zs) + at[2])]
    };
  }
  // world axis that a local axis maps to under rot (mirror does not change axes)
  function axisAfterRot(localAxis, rot) {
    const r = ((rot || 0) % 360 + 360) % 360;
    if (localAxis === 2 || r === 0 || r === 180) return localAxis;
    return localAxis === 0 ? 1 : 0;
  }
  const vol = a => (a.max[0] - a.min[0]) * (a.max[1] - a.min[1]) * (a.max[2] - a.min[2]);
  function inter(a, b) {
    const min = [], max = [];
    for (let i = 0; i < 3; i++) {
      min[i] = Math.max(a.min[i], b.min[i]); max[i] = Math.min(a.max[i], b.max[i]);
      if (max[i] - min[i] <= EPS) return null;
    }
    return { min, max };
  }
  const inside = (p, a) => p[0] > a.min[0] && p[0] < a.max[0] && p[1] > a.min[1] && p[1] < a.max[1] && p[2] > a.min[2] && p[2] < a.max[2];
  function uniq(arr) {
    arr.sort((a, b) => a - b);
    const out = [];
    for (const v of arr) if (!out.length || v - out[out.length - 1] > 1e-5) out.push(v);
    return out;
  }

  // Decompose (union of adds) minus (union of cuts) into grid cells.
  // Returns {xs, ys, zs, occ(i,j,k) -> 0|1|2 (2 = tenon), cells:[{min,max,tenon}], bbox}
  function boxSolid(adds, cuts, tenons) {
    cuts = cuts || []; tenons = tenons || [];
    const all = adds.concat(cuts);
    const xs = uniq(all.flatMap(a => [a.min[0], a.max[0]]));
    const ys = uniq(all.flatMap(a => [a.min[1], a.max[1]]));
    const zs = uniq(all.flatMap(a => [a.min[2], a.max[2]]));
    const nx = xs.length - 1, ny = ys.length - 1, nz = zs.length - 1;
    const grid = new Uint8Array(Math.max(0, nx * ny * nz));
    const cells = [];
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
      const c = [(xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2, (zs[k] + zs[k + 1]) / 2];
      if (!adds.some(a => inside(c, a)) || cuts.some(a => inside(c, a))) continue;
      const t = tenons.some(a => inside(c, a));
      grid[(i * ny + j) * nz + k] = t ? 2 : 1;
      cells.push({ min: [xs[i], ys[j], zs[k]], max: [xs[i + 1], ys[j + 1], zs[k + 1]], tenon: t });
    }
    const occ = (i, j, k) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) ? 0 : grid[(i * ny + j) * nz + k];
    let bbox = null;
    for (const c of cells) {
      if (!bbox) bbox = { min: c.min.slice(), max: c.max.slice() };
      else for (let a = 0; a < 3; a++) { bbox.min[a] = Math.min(bbox.min[a], c.min[a]); bbox.max[a] = Math.max(bbox.max[a], c.max[a]); }
    }
    return { xs, ys, zs, nx, ny, nz, occ, cells, bbox };
  }

  // Surface quads and crease edges for rendering. Quads: {n:[axis,sign], v:[4 pts]}. Edges: [[p,q],...]
  function boxSurface(S) {
    const { xs, ys, zs, nx, ny, nz, occ } = S;
    const C = [xs, ys, zs];
    const quads = [];
    const filled = (i, j, k) => occ(i, j, k) > 0;
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
      if (!filled(i, j, k)) continue;
      const idx = [i, j, k];
      for (let a = 0; a < 3; a++) for (const s of [-1, 1]) {
        const nb = idx.slice(); nb[a] += s;
        if (filled(nb[0], nb[1], nb[2])) continue;
        const b = (a + 1) % 3, c = (a + 2) % 3;
        const pa = C[a][idx[a] + (s > 0 ? 1 : 0)];
        const b0 = C[b][idx[b]], b1 = C[b][idx[b] + 1], c0 = C[c][idx[c]], c1 = C[c][idx[c] + 1];
        const mk = (bv, cv) => { const p = [0, 0, 0]; p[a] = pa; p[b] = bv; p[c] = cv; return p; };
        const v = s > 0 ? [mk(b0, c0), mk(b1, c0), mk(b1, c1), mk(b0, c1)] : [mk(b0, c0), mk(b0, c1), mk(b1, c1), mk(b1, c0)];
        quads.push({ n: [a, s], v });
      }
    }
    // An edge segment along axis a at grid lines (b,c) is a crease when its 4 neighbouring cells
    // are filled in a pattern other than empty, full, or a flat pair.
    const edges = [];
    const N = [nx, ny, nz];
    for (let a = 0; a < 3; a++) {
      const b = (a + 1) % 3, c = (a + 2) % 3;
      for (let ia = 0; ia < N[a]; ia++) for (let ib = 0; ib <= N[b]; ib++) for (let ic = 0; ic <= N[c]; ic++) {
        const q = [];
        for (const [db, dc] of [[-1, -1], [0, -1], [0, 0], [-1, 0]]) {
          const id = [0, 0, 0]; id[a] = ia; id[b] = ib + db; id[c] = ic + dc;
          q.push(filled(id[0], id[1], id[2]) ? 1 : 0);
        }
        const n = q[0] + q[1] + q[2] + q[3];
        const crease = n === 1 || n === 3 || (n === 2 && q[0] === q[2]);
        if (!crease) continue;
        const p0 = [0, 0, 0], p1 = [0, 0, 0];
        p0[a] = C[a][ia]; p1[a] = C[a][ia + 1]; p0[b] = p1[b] = C[b][ib]; p0[c] = p1[c] = C[c][ic];
        edges.push([p0, p1]);
      }
    }
    // merge collinear consecutive segments
    const key = (e) => { const d = e[0].map((v, i) => e[1][i] - v); const a = d.findIndex(v => Math.abs(v) > EPS); return a + '|' + e[0].map((v, i) => i === a ? '' : v.toFixed(5)).join(','); };
    const groups = {};
    for (const e of edges) { const k = key(e); (groups[k] = groups[k] || []).push(e); }
    const merged = [];
    for (const k in groups) {
      const a = +k.split('|')[0];
      const g = groups[k].sort((p, q) => p[0][a] - q[0][a]);
      let cur = [g[0][0].slice(), g[0][1].slice()];
      for (let i = 1; i < g.length; i++) {
        if (Math.abs(g[i][0][a] - cur[1][a]) < EPS) cur[1] = g[i][1].slice();
        else { merged.push(cur); cur = [g[i][0].slice(), g[i][1].slice()]; }
      }
      merged.push(cur);
    }
    return { quads, edges: merged };
  }

  // ---------- shaped parts: curves, angles and turnings ----------
  // A part is still its blank (boxes less box cuts), then shaped like the wood is: `outline` keeps
  // what lies inside a profile seen along one axis (an arched top, a round top, a taper, a splayed
  // leg), `cutout` removes what lies inside one (a mitre, a curved cutout, a cove), `lathe` keeps
  // what lies inside a turned profile, and `roundover` / `chamfer` ease the blank's edges. Tenons
  // are never trimmed. The drawings, 3D view and patterns get the exact shape (a mesh cut by BSP);
  // the checks see it as cells on a lattice that every part shares, so two mitred faces meet cell
  // for cell, and cells the curve passes through are counted as touching, not as interference.
  const CURVE_TOL = 0.006;   // chord error of a drawn curve, in inches
  const FACES = { left: [0, -1], right: [0, 1], front: [1, -1], back: [1, 1], bottom: [2, -1], top: [2, 1] };
  const AXN = { x: 0, y: 1, z: 2 };
  // the drawing axes (u, v) of a profile seen along axis a
  const plAxes = a => a === 0 ? [1, 2] : a === 1 ? [0, 2] : [0, 1];
  const isShape = s => !!(s && (s.outline || s.cutout || s.lathe || s.splay || s.roundover != null || s.chamfer != null));
  let SID = 0;   // surface ids: the facets of one curve share one, so no crease is drawn between them
  const JIT = [1.17e-7, 2.31e-7, 3.07e-7];

  const sub2 = (a, b) => [a[0] - b[0], a[1] - b[1]], len2 = a => Math.hypot(a[0], a[1]);
  const cross2 = (a, b) => a[0] * b[1] - a[1] * b[0];
  function arcSteps(r, sweep) {
    const st = Math.min(Math.PI / 16, 2 * Math.acos(Math.max(-1, 1 - CURVE_TOL / Math.max(r, 1e-6))));
    return 2 * Math.max(1, Math.ceil(Math.abs(sweep) / st / 2));   // even, so an arc's middle is a point
  }
  function circum(a, b, c) {
    const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    if (Math.abs(d) < 1e-12) return null;
    const A = a[0] * a[0] + a[1] * a[1], B = b[0] * b[0] + b[1] * b[1], Cc = c[0] * c[0] + c[1] * c[1];
    return [(A * (b[1] - c[1]) + B * (c[1] - a[1]) + Cc * (a[1] - b[1])) / d, (A * (c[0] - b[0]) + B * (a[0] - c[0]) + Cc * (b[0] - a[0])) / d];
  }
  // points along an arc about c from p0 (left out) to p1, counter-clockwise (dir 1) or clockwise (-1)
  function arcTo(p0, p1, c, dir) {
    const r = len2(sub2(p0, c));
    const a0 = Math.atan2(p0[1] - c[1], p0[0] - c[0]), a1 = Math.atan2(p1[1] - c[1], p1[0] - c[0]);
    let sw = a1 - a0;
    if (dir > 0) while (sw <= 1e-9) sw += 2 * Math.PI; else while (sw >= -1e-9) sw -= 2 * Math.PI;
    const n = arcSteps(r, sw), out = [];
    for (let i = 1; i < n; i++) { const t = a0 + sw * i / n; out.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]); }
    out.push(p1.slice());
    return { pts: out, c, r, sweep: sw };
  }
  // centripetal Catmull-Rom through p0 and the listed points
  function curveTo(p0, list) {
    const P = [p0].concat(list), out = [];
    const ext = (a, b) => [2 * a[0] - b[0], 2 * a[1] - b[1]];
    for (let i = 0; i < P.length - 1; i++) {
      const a = i ? P[i - 1] : ext(P[0], P[1]), b = P[i], c = P[i + 1], d = i + 2 < P.length ? P[i + 2] : ext(P[i + 1], P[i]);
      const ta = 0, tb = ta + Math.sqrt(len2(sub2(b, a)) || 1e-9), tc = tb + Math.sqrt(len2(sub2(c, b)) || 1e-9), td = tc + Math.sqrt(len2(sub2(d, c)) || 1e-9);
      const n = Math.max(4, Math.min(48, Math.ceil(len2(sub2(c, b)) / 0.2)));
      const L = (p, q, t0, t1, t) => [(p[0] * (t1 - t) + q[0] * (t - t0)) / (t1 - t0), (p[1] * (t1 - t) + q[1] * (t - t0)) / (t1 - t0)];
      for (let k = 1; k <= n; k++) {
        const t = tb + (tc - tb) * k / n;
        const A1 = L(a, b, ta, tb, t), A2 = L(b, c, tb, tc, t), A3 = L(c, d, tc, td, t);
        const B1 = L(A1, A2, ta, tc, t), B2 = L(A2, A3, tb, td, t);
        out.push(k === n ? c.slice() : L(B1, B2, tb, tc, t));
      }
    }
    return out;
  }

  // A profile: points [u, v] (or [u, v, r] to round that corner), { arc: [u, v], through | center |
  // rise }, { curve: [[u, v], ...] }, { bezier: [[cu, cv], ([cu, cv],) [u, v]] }, or a whole
  // { circle: [cu, cv, r] } / { ellipse: [cu, cv, ru, rv] }.
  // -> { pts (counter-clockwise, closed), sid (surface id of the edge from pts[i] to pts[i+1]),
  //      nodes (the points as written, for dimensions), arcs ({ c, r, mid } for radius labels) }
  function profile(spec, open) {
    const L = parseLen, P2 = q => [L(q[0]), L(q[1])];
    const pts = [], sid = [], nodes = [], arcs = [], fil = [], curves = [];
    if (spec && !Array.isArray(spec) && (spec.circle || spec.ellipse)) {
      const e = (spec.circle || spec.ellipse).map(L), ru = e[2], rv = spec.circle ? e[2] : e[3];
      const n = 4 * Math.ceil(arcSteps(Math.max(ru, rv), 2 * Math.PI) / 4), id = ++SID;
      for (let i = 0; i < n; i++) { const t = 2 * Math.PI * i / n; pts.push([e[0] + ru * Math.cos(t), e[1] + rv * Math.sin(t)]); sid.push(id); }
      for (const t of [0, 1, 2, 3]) nodes.push([e[0] + ru * Math.cos(t * Math.PI / 2), e[1] + rv * Math.sin(t * Math.PI / 2)]);
      arcs.push({ c: [e[0], e[1]], r: ru, rv, mid: [e[0] + ru * Math.SQRT1_2, e[1] + rv * Math.SQRT1_2], circle: true });
      return { pts, sid, nodes, arcs, fil, curves };
    }
    if (!Array.isArray(spec) || !spec.length) throw new Error('A profile needs a list of points, or a circle or ellipse.');
    const add = (p, id) => { if (pts.length) sid[pts.length - 1] = id; pts.push(p); sid.push(null); };
    // which way is out: a positive rise bulges away from the inside of the profile (a lathe profile's
    // inside is toward its axis)
    const ends = spec.map(e => Array.isArray(e) ? P2(e) : e.arc ? P2(e.arc) : e.curve ? P2(e.curve[e.curve.length - 1]) : e.bezier ? P2(e.bezier[e.bezier.length - 1]) : null).filter(Boolean);
    if (open && ends.length) ends.push([0, ends[ends.length - 1][1]], [0, ends[0][1]]);
    const outward = area2(ends) >= 0 ? -1 : 1;   // counter-clockwise: the inside is on the left
    for (const e of spec) {
      if (Array.isArray(e)) {
        const p = P2(e); add(p, ++SID); nodes.push(p);
        if (e.length > 2 && L(e[2]) > 0) fil[pts.length - 1] = L(e[2]);
        continue;
      }
      if (!pts.length) throw new Error('A profile starts with a point.');
      const p0 = pts[pts.length - 1], id = ++SID;
      if (e.arc) {
        const p1 = P2(e.arc); let A;
        if (e.center) {
          const c = P2(e.center), cr = cross2(sub2(p0, c), sub2(p1, c));
          let dir = e.ccw != null ? (e.ccw ? 1 : -1) : (cr >= 0 ? 1 : -1);
          if (e.long && e.ccw == null) dir = -dir;
          A = arcTo(p0, p1, c, dir);
        } else {
          let m;
          if (e.through) m = P2(e.through);
          else if (e.rise != null) {
            const d = sub2(p1, p0), l = len2(d) || 1, rs = L(e.rise);
            m = [(p0[0] + p1[0]) / 2 - outward * d[1] / l * rs, (p0[1] + p1[1]) / 2 + outward * d[0] / l * rs];
          } else throw new Error('An arc needs through, center or rise.');
          const c = circum(p0, m, p1);
          if (!c) { add(p1, id); nodes.push(p1); continue; }   // a straight "arc" is a line
          A = arcTo(p0, p1, c, cross2(sub2(m, p0), sub2(p1, m)) > 0 ? 1 : -1);
        }
        for (const q of A.pts) add(q, id);
        nodes.push(p1);
        const ma = Math.atan2(p0[1] - A.c[1], p0[0] - A.c[0]) + A.sweep / 2;
        arcs.push({ c: A.c, r: A.r, mid: [A.c[0] + A.r * Math.cos(ma), A.c[1] + A.r * Math.sin(ma)], a: p0, b: p1, sweep: Math.abs(A.sweep) });
      } else if (e.curve) {
        const list = e.curve.map(P2);
        for (const q of curveTo(p0, list)) add(q, id);
        nodes.push(list[list.length - 1]);
        curves.push([p0].concat(list));
      } else if (e.bezier) {
        // a Bézier segment: [control, end] (quadratic) or [control, control, end] (cubic), as a
        // drawing program draws it; laid out in the shop through points marked along it
        const cs = e.bezier.map(P2);
        if (cs.length < 2 || cs.length > 3) throw new Error('A bezier is [control, end] or [control, control, end].');
        const ctl = [p0].concat(cs), at = t => { let q = ctl; while (q.length > 1) q = q.slice(1).map((b, k) => [q[k][0] + (b[0] - q[k][0]) * t, q[k][1] + (b[1] - q[k][1]) * t]); return q[0]; };
        const reach = ctl.slice(1).reduce((s2, q, k) => s2 + len2(sub2(q, ctl[k])), 0), n = Math.max(8, Math.min(96, Math.ceil(reach / 0.15)));
        for (let k = 1; k <= n; k++) add(k === n ? cs[cs.length - 1].slice() : at(k / n), id);
        nodes.push(cs[cs.length - 1]);
        curves.push([0, 0.25, 0.5, 0.75, 1].map(at));
      } else throw new Error('Unknown profile entry: ' + JSON.stringify(e));
    }
    // a closing entry that lands on the start point
    if (pts.length > 2 && len2(sub2(pts[0], pts[pts.length - 1])) < 1e-6) { const id = sid[pts.length - 2]; pts.pop(); sid.pop(); sid[pts.length - 1] = id; }
    if (!open) sid[pts.length - 1] = sid[pts.length - 1] || ++SID;
    return { pts, sid, nodes, arcs, fil, curves };
  }
  // round the corners that asked for it ([u, v, r]): only straight edges meet there
  function fillet(P) {
    if (!P.fil.length) return P;
    const n = P.pts.length, pts = [], sid = [];
    for (let i = 0; i < n; i++) {
      const p = P.pts[i], r = P.fil[i];
      if (!r) { pts.push(p); sid.push(P.sid[i]); continue; }
      const a = P.pts[(i - 1 + n) % n], b = P.pts[(i + 1) % n];
      const d1 = sub2(a, p), d2 = sub2(b, p), l1 = len2(d1), l2 = len2(d2);
      const u1 = [d1[0] / l1, d1[1] / l1], u2 = [d2[0] / l2, d2[1] / l2];
      const th = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1])));
      if (th < 1e-3 || th > Math.PI - 1e-3) { pts.push(p); sid.push(P.sid[i]); continue; }
      const t = Math.min(r / Math.tan(th / 2), l1 * 0.999, l2 * 0.999), rr = t * Math.tan(th / 2);
      const bis = [u1[0] + u2[0], u1[1] + u2[1]], bl = len2(bis), h = rr / Math.sin(th / 2);
      const c = [p[0] + bis[0] / bl * h, p[1] + bis[1] / bl * h];
      const s = [p[0] + u1[0] * t, p[1] + u1[1] * t], e = [p[0] + u2[0] * t, p[1] + u2[1] * t];
      const A = arcTo(s, e, c, cross2(u1, u2) < 0 ? 1 : -1), id = ++SID;
      pts.push(s); sid.push(id);
      A.pts.forEach((q, k) => { pts.push(q); sid.push(k === A.pts.length - 1 ? P.sid[i] : id); });
      P.arcs.push({ c, r: rr, mid: [c[0] - bis[0] / bl * rr, c[1] - bis[1] / bl * rr], a: s, b: e, sweep: Math.PI - th, fillet: true });
    }
    return Object.assign({}, P, { pts, sid });
  }
  function area2(pts) { let s = 0; for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; }
  function ccw(P) {
    if (area2(P.pts) >= 0) return P;
    const n = P.pts.length;
    return Object.assign({}, P, { pts: P.pts.slice().reverse(), sid: P.pts.map((_, k) => P.sid[((n - 2 - k) % n + n) % n]) });
  }
  function inPoly(q, pts) {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i], b = pts[j];
      if ((a[1] > q[1]) !== (b[1] > q[1]) && q[0] < (b[0] - a[0]) * (q[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  }
  // ear clipping, for the end caps of a prism (a cap may be concave; BSP polygons must be convex)
  function triangulate(pts) {
    const idx = pts.map((_, i) => i), tris = [];
    let guard = 0;
    while (idx.length > 3 && guard++ < 10000) {
      let cut = false;
      for (let k = 0; k < idx.length; k++) {
        const i0 = idx[(k - 1 + idx.length) % idx.length], i1 = idx[k], i2 = idx[(k + 1) % idx.length];
        const a = pts[i0], b = pts[i1], c = pts[i2];
        if (cross2(sub2(b, a), sub2(c, b)) <= 1e-12) continue;
        let ear = true;
        for (const j of idx) {
          if (j === i0 || j === i1 || j === i2) continue;
          const p = pts[j];
          if (cross2(sub2(b, a), sub2(p, a)) > 1e-12 && cross2(sub2(c, b), sub2(p, b)) > 1e-12 && cross2(sub2(a, c), sub2(p, c)) > 1e-12) { ear = false; break; }
        }
        if (!ear) continue;
        tris.push([i0, i1, i2]); idx.splice(k, 1); cut = true; break;
      }
      if (!cut) { idx.splice(0, 1); }   // degenerate: drop a point rather than hang
    }
    if (idx.length === 3) tris.push(idx.slice());
    return tris;
  }

  // ---- BSP solids, after csg.js (Evan Wallace, MIT): polygons {v: [pts], n, w, s} ----
  const PEPS = 1e-5;
  const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm3 = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  function poly(v, s) {
    // Newell's normal: fine for the long thin facets curves make
    const n = [0, 0, 0];
    for (let i = 0; i < v.length; i++) { const a = v[i], b = v[(i + 1) % v.length]; n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]); }
    const l = Math.hypot(n[0], n[1], n[2]);
    if (l < 1e-12) return null;
    const nn = [n[0] / l, n[1] / l, n[2] / l];
    return { v, n: nn, w: dot3(nn, v[0]), s };
  }
  const flip = P => ({ v: P.v.slice().reverse(), n: P.n.map(x => -x), w: -P.w, s: P.s });
  const TY = new Uint8Array(4096);
  function split(pl, P, coF, coB, F, B) {
    let type = 0;
    const n = pl.n, V = P.v;
    for (let i = 0; i < V.length; i++) { const v = V[i], t = n[0] * v[0] + n[1] * v[1] + n[2] * v[2] - pl.w, ty = t < -PEPS ? 2 : t > PEPS ? 1 : 0; type |= ty; TY[i] = ty; }
    const types = type === 3 ? TY.slice(0, V.length) : null;
    if (type === 0) (dot3(pl.n, P.n) > 0 ? coF : coB).push(P);
    else if (type === 1) F.push(P);
    else if (type === 2) B.push(P);
    else {
      const f = [], b = [];
      for (let i = 0; i < P.v.length; i++) {
        const j = (i + 1) % P.v.length, ti = types[i], tj = types[j], vi = P.v[i], vj = P.v[j];
        if (ti !== 2) f.push(vi);
        if (ti !== 1) b.push(ti !== 2 ? vi.slice() : vi);
        if ((ti | tj) === 3) {
          const t = (pl.w - dot3(pl.n, vi)) / dot3(pl.n, sub3(vj, vi)), v = lerp3(vi, vj, t);
          f.push(v); b.push(v.slice());
        }
      }
      if (f.length >= 3) F.push({ v: f, n: P.n, w: P.w, s: P.s });
      if (b.length >= 3) B.push({ v: b, n: P.n, w: P.w, s: P.s });
    }
  }
  function bsp(polys) { const N = { plane: null, front: null, back: null, polys: [] }; if (polys && polys.length) build(N, polys); return N; }
  function build(N, polys) {
    if (!polys.length) return;
    if (!N.plane) N.plane = { n: polys[0].n, w: polys[0].w };
    const F = [], B = [];
    for (const P of polys) split(N.plane, P, N.polys, N.polys, F, B);
    if (F.length) { N.front = N.front || bsp(); build(N.front, F); }
    if (B.length) { N.back = N.back || bsp(); build(N.back, B); }
  }
  function invert(N) {
    N.polys = N.polys.map(flip);
    if (N.plane) N.plane = { n: N.plane.n.map(x => -x), w: -N.plane.w };
    if (N.front) invert(N.front); if (N.back) invert(N.back);
    const t = N.front; N.front = N.back; N.back = t;
  }
  function clipPolys(N, polys) {
    if (!N.plane) return polys.slice();
    let F = [], B = [];
    for (const P of polys) split(N.plane, P, F, B, F, B);
    if (N.front) F = clipPolys(N.front, F);
    B = N.back ? clipPolys(N.back, B) : [];
    return F.concat(B);
  }
  function clipTo(N, O) { N.polys = clipPolys(O, N.polys); if (N.front) clipTo(N.front, O); if (N.back) clipTo(N.back, O); }
  function allPolys(N) { let out = N.polys.slice(); if (N.front) out = out.concat(allPolys(N.front)); if (N.back) out = out.concat(allPolys(N.back)); return out; }
  function csgSubtract(a, b) {
    if (!a.length || !b.length) return a;
    const A = bsp(a), B = bsp(b);
    invert(A); clipTo(A, B); clipTo(B, A); invert(B); clipTo(B, A); invert(B); build(A, allPolys(B)); invert(A);
    return allPolys(A);
  }
  const bboxPolys = polys => { if (!polys.length) return null; const b = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }; for (const P of polys) for (const v of P.v) for (let k = 0; k < 3; k++) { b.min[k] = Math.min(b.min[k], v[k]); b.max[k] = Math.max(b.max[k], v[k]); } return b; };
  function boxPolys(a, s) {
    const out = [];
    for (let ax = 0; ax < 3; ax++) for (const sg of [-1, 1]) {
      const b = (ax + 1) % 3, c = (ax + 2) % 3, pa = sg > 0 ? a.max[ax] : a.min[ax];
      const mk = (bv, cv) => { const p = [0, 0, 0]; p[ax] = pa; p[b] = bv; p[c] = cv; return p; };
      const v = sg > 0 ? [mk(a.min[b], a.min[c]), mk(a.max[b], a.min[c]), mk(a.max[b], a.max[c]), mk(a.min[b], a.max[c])]
        : [mk(a.min[b], a.min[c]), mk(a.min[b], a.max[c]), mk(a.max[b], a.max[c]), mk(a.max[b], a.min[c])];
      out.push(poly(v, s || null));
    }
    return out;
  }
  // a profile (counter-clockwise in u, v) pushed along axis a from s0 to s1
  function prismPolys(P, a, s0, s1) {
    const [ua, va] = plAxes(a), out = [];
    const at = (q, s) => { const p = [0, 0, 0]; p[ua] = q[0]; p[va] = q[1]; p[a] = s; return p; };
    const n = P.pts.length;
    const orient = (v, want, s) => { let Q = poly(v, s); if (!Q) return; if (dot3(Q.n, want) < 0) Q = flip(Q); out.push(Q); };
    for (let i = 0; i < n; i++) {
      const p = P.pts[i], q = P.pts[(i + 1) % n], d = sub2(q, p), w = [0, 0, 0];
      w[ua] = d[1]; w[va] = -d[0];   // outward, right of travel
      orient([at(p, s0), at(q, s0), at(q, s1), at(p, s1)], w, P.sid[i]);
    }
    for (const t of triangulate(P.pts)) for (const [s, sg] of [[s0, -1], [s1, 1]]) { const w = [0, 0, 0]; w[a] = sg; orient(t.map(k => at(P.pts[k], s)), w, null); }
    return out;
  }
  // a turned profile [r, along] revolved about axis a through (cu, cv)
  function lathePolys(P, a, c) {
    const [ua, va] = plAxes(a), out = [];
    const rmax = Math.max(...P.pts.map(q => q[0]));
    const N = Math.max(24, 4 * Math.ceil(arcSteps(rmax, 2 * Math.PI) / 4));
    const at = (r, s, k) => { const t = 2 * Math.PI * k / N, p = [0, 0, 0]; p[ua] = c[0] + r * Math.cos(t); p[va] = c[1] + r * Math.sin(t); p[a] = s; return p; };
    const n = P.pts.length;
    for (let i = 0; i < n; i++) {
      const p = P.pts[i], q = P.pts[(i + 1) % n];
      if (p[0] < 1e-9 && q[0] < 1e-9) continue;
      const out2 = [q[1] - p[1], -(q[0] - p[0])];   // outward in (r, along): right of travel
      for (let k = 0; k < N; k++) {
        const v = [at(p[0], p[1], k), at(q[0], q[1], k), at(q[0], q[1], k + 1), at(p[0], p[1], k + 1)].filter((x, j, arr) => j === 0 || len2(sub2([x[ua], x[va]], [arr[j - 1][ua], arr[j - 1][va]])) > 1e-9 || Math.abs(x[a] - arr[j - 1][a]) > 1e-9);
        if (v.length < 3) continue;
        let Q = poly(v, P.sid[i]); if (!Q) continue;
        const t = 2 * Math.PI * (k + 0.5) / N, w = [0, 0, 0]; w[ua] = out2[0] * Math.cos(t); w[va] = out2[0] * Math.sin(t); w[a] = out2[1];
        if (dot3(Q.n, w) < 0) Q = flip(Q);
        out.push(Q);
      }
    }
    return out;
  }

  // a profile offset into its own inside by d (outward when d < 0): each corner moves along its
  // bisector, as a router bearing's path does on a convex edge
  function offsetPts(pts, d) {
    if (!d) return pts.map(q => q.slice());
    const n = pts.length;
    return pts.map((p, i) => {
      const a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n];
      const t1 = sub2(p, a), t2 = sub2(b, p), l1 = len2(t1) || 1, l2 = len2(t2) || 1;
      const n1 = [-t1[1] / l1, t1[0] / l1], n2 = [-t2[1] / l2, t2[0] / l2];   // left normals: inside, counter-clockwise
      const k = Math.max(0.25, 1 + n1[0] * n2[0] + n1[1] * n2[1]);
      return [p[0] + d * (n1[0] + n2[0]) / k, p[1] + d * (n1[1] + n2[1]) / k];
    });
  }
  // a solid lofted through rings of one profile: [{ s, d }] from one end to the other, each ring the
  // profile offset by d at s along axis a; edge i's band keeps one surface id per run of rings
  function loftPolys(P, a, rings, ids) {
    const [ua, va] = plAxes(a), out = [], n = P.pts.length;
    const at = (q, s2) => { const p = [0, 0, 0]; p[ua] = q[0]; p[va] = q[1]; p[a] = s2; return p; };
    const R = rings.map(r => offsetPts(P.pts, r.d));
    const orient = (v, want, sid) => { let Q = poly(v, sid); if (!Q) return; if (dot3(Q.n, want) < 0) Q = flip(Q); out.push(Q); };
    for (let j = 0; j + 1 < rings.length; j++) {
      if (Math.abs(rings[j + 1].s - rings[j].s) < 1e-9) continue;
      for (let i = 0; i < n; i++) {
        const p = P.pts[i], q = P.pts[(i + 1) % n], d = sub2(q, p), w = [0, 0, 0];
        w[ua] = d[1]; w[va] = -d[0];
        orient([at(R[j][i], rings[j].s), at(R[j][(i + 1) % n], rings[j].s), at(R[j + 1][(i + 1) % n], rings[j + 1].s), at(R[j + 1][i], rings[j + 1].s)], w, ids(i, j));
      }
    }
    const lo = rings[0].s < rings[rings.length - 1].s ? -1 : 1;
    for (const [k, sg] of [[0, lo], [rings.length - 1, -lo]]) for (const t of triangulate(R[k])) { const w = [0, 0, 0]; w[a] = sg; orient(t.map(m => at(R[k][m], rings[k].s)), w, null); }
    return out;
  }
  // a straight stick of section w x d along unit u from T, frame e1, e2: its eight corners as a solid
  function stickPolys(T, u, e1, e2, w, d, t0, t1) {
    const c = (sa, sb, t) => [0, 1, 2].map(k => T[k] + e1[k] * sa * w / 2 + e2[k] * sb * d / 2 + u[k] * t);
    const out = [], mid = c(0, 0, (t0 + t1) / 2);
    const face = v => { let Q = poly(v, null); if (!Q) return; const f = [0, 1, 2].map(k => v.reduce((s2, p) => s2 + p[k], 0) / v.length - mid[k]); if (dot3(Q.n, f) < 0) Q = flip(Q); out.push(Q); };
    for (const sa of [-1, 1]) face([c(sa, -1, t0), c(sa, 1, t0), c(sa, 1, t1), c(sa, -1, t1)]);
    for (const sb of [-1, 1]) face([c(-1, sb, t0), c(1, sb, t0), c(1, sb, t1), c(-1, sb, t1)]);
    for (const t of [t0, t1]) face([c(-1, -1, t), c(1, -1, t), c(1, 1, t), c(-1, 1, t)]);
    return out;
  }
  // distance from a point to the nearest edge of a closed polygon
  function edgeDist(q, pts) {
    let best = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length], ab = sub2(b, a), L = ab[0] * ab[0] + ab[1] * ab[1] || 1e-18;
      const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * ab[0] + (q[1] - a[1]) * ab[1]) / L));
      best = Math.min(best, Math.hypot(q[0] - a[0] - ab[0] * t, q[1] - a[1] - ab[1] * t));
    }
    return best;
  }

  // ---- compiling a part's shapes (part coordinates) ----
  const grow3 = (b, d) => ({ min: b.min.map(v => v - d), max: b.max.map(v => v + d) });
  function unionBox(list) { let u = null; for (const a of list) u = u ? { min: u.min.map((v, k) => Math.min(v, a.min[k])), max: u.max.map((v, k) => Math.max(v, a.max[k])) } : { min: a.min.slice(), max: a.max.slice() }; return u; }
  // the box of a profile's boundary that lies inside the blank: where the shape changes the wood
  function boundaryBox(P, a, s0, s1, blank) {
    const [ua, va] = plAxes(a), b = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    const n = P.pts.length;
    const hit = q => {
      if (q[0] < blank.min[ua] - EPS || q[0] > blank.max[ua] + EPS || q[1] < blank.min[va] - EPS || q[1] > blank.max[va] + EPS) return;
      b.min[ua] = Math.min(b.min[ua], q[0]); b.max[ua] = Math.max(b.max[ua], q[0]); b.min[va] = Math.min(b.min[va], q[1]); b.max[va] = Math.max(b.max[va], q[1]);
    };
    for (let i = 0; i < n; i++) {
      const p = P.pts[i], q = P.pts[(i + 1) % n], m = Math.max(1, Math.ceil(len2(sub2(q, p)) / 0.125));
      for (let k = 0; k <= m; k++) hit([p[0] + (q[0] - p[0]) * k / m, p[1] + (q[1] - p[1]) * k / m]);
    }
    if (b.min[ua] > b.max[ua]) return null;
    b.min[a] = Math.max(s0, blank.min[a]); b.max[a] = Math.min(s1, blank.max[a]);
    for (const k of [ua, va]) { b.min[k] = Math.max(blank.min[k], b.min[k] - 1 / 16); b.max[k] = Math.min(blank.max[k], b.max[k] + 1 / 16); }
    return b.max[a] > b.min[a] ? b : null;
  }
  function edgeList(spec, ext) {
    const all = [];
    for (const [fa, sa] of Object.values(FACES)) for (const [fb, sb] of Object.values(FACES)) if (fa < fb) all.push([[fa, sa], [fb, sb]]);
    const named = n => {
      n = String(n).toLowerCase().trim();
      if (n === 'all') return all;
      if (n === 'long') { const la = ext.indexOf(Math.max(...ext)); return all.filter(e => e[0][0] !== la && e[1][0] !== la); }
      const ws = n.split(/[\s,+&-]+/).filter(Boolean).map(w => FACES[w]);
      if (ws.some(w => !w)) throw new Error('Unknown edge "' + n + '": use top, bottom, front, back, left, right, a pair like top-front, long or all.');
      if (ws.length === 1) return all.filter(e => e.some(f => f[0] === ws[0][0] && f[1] === ws[0][1]));
      if (ws.length === 2 && ws[0][0] !== ws[1][0]) return all.filter(e => e.every(f => ws.some(w => w[0] === f[0] && w[1] === f[1])));
      throw new Error('Edge "' + n + '" does not name an edge.');
    };
    const out = [], seen = new Set();
    for (const n of [].concat(spec || 'all')) for (const e of named(n)) { const k = e.join(); if (!seen.has(k)) { seen.add(k); out.push(e); } }
    return out;
  }
  function compileShapes(p, loc) {
    const list = (p.shape || []).filter(isShape);
    if (!list.length) return [];
    const body = loc.adds.filter(a => !loc.tenons.includes(a));
    const blank = unionBox(body.length ? body : loc.adds);
    if (!blank) return [];
    const big = grow3(blank, 1), out = [];
    for (const s of list) {
      const tool = s.tool;
      if ((s.outline || s.cutout) && s.turn != null && Number(s.turn) % 360 !== 0) {
        // a profile seen along a level line turned `turn` degrees about z (counter-clockwise from
        // above): a taper or arch down the length of a part that runs at an angle in plan (a 45°
        // bracket). The profile is drawn as if the line were x (axis 'y') or y (axis 'x') before
        // the turn: u measured from `from` ([x, y], default the part's origin) along the turned
        // direction, v the height z, as on any other profile.
        const a = AXN[s.axis || 'y'], keep = !!s.outline;
        if (a == null || a === 2) throw new Error('Part ' + p.id + ': a turned profile is seen along x or y (turn swings it about z).');
        if (s.ease) throw new Error('Part ' + p.id + ': ease does not follow a turned profile yet; round the edges with a separate roundover.');
        const th = Number(s.turn) * Math.PI / 180, co = Math.cos(th), si = Math.sin(th);
        const O = s.from ? [parseLen(s.from[0]), parseLen(s.from[1])] : [0, 0];
        // part point -> the profile's own frame (before the turn), and back
        const fwd = q => { const dx = q[0] - O[0], dy = q[1] - O[1]; return [co * dx + si * dy, -si * dx + co * dy, q[2]]; };
        const back = c => [O[0] + co * c[0] - si * c[1], O[1] + si * c[0] + co * c[1], c[2]];
        const P = ccw(fillet(profile(s.outline || s.cutout)));
        const corners = [];
        for (const x of [blank.min[0], blank.max[0]]) for (const y of [blank.min[1], blank.max[1]]) corners.push(fwd([x, y, 0]));
        const reach = [Math.min(...corners.map(c => c[a])) - 1, Math.max(...corners.map(c => c[a])) + 1];
        const sp = s.span ? s.span.map(parseLen).sort((x, y) => x - y) : reach;
        const [ua, va] = plAxes(a);
        const mapPolys = polys => polys.map(Q => poly(Q.v.map(back), Q.s)).filter(Boolean);
        out.push({
          kind: keep ? 'outline' : 'cutout', keep, axis: a, turn: Number(s.turn), from: O, span: sp, prof: P, tool, region: { min: blank.min.slice(), max: blank.max.slice() }, vary: [0, 1, 2], src: s,
          toFrame: fwd,
          removes: q => {
            const c = fwd(q), inSpan = c[a] > sp[0] && c[a] < sp[1], inside = inPoly([c[ua], c[va]], P.pts);
            return inSpan && inside !== keep;
          },
          cutter() {
            if (!keep) return mapPolys(prismPolys(P, a, sp[0], sp[1]));
            // the slab of the blank the span covers, in the profile's frame, less the profile
            const slab = { min: [0, 1].map(k => Math.min(...corners.map(c => c[k])) - 1).concat(big.min[2]), max: [0, 1].map(k => Math.max(...corners.map(c => c[k])) + 1).concat(big.max[2]) };
            slab.min[a] = Math.max(sp[0], reach[0]); slab.max[a] = Math.min(sp[1], reach[1]);
            return csgSubtract(mapPolys(boxPolys(slab)), mapPolys(prismPolys(P, a, slab.min[a] - 0.5, slab.max[a] + 0.5)));
          }
        });
      } else if (s.outline || s.cutout) {
        const a = AXN[s.axis || 'y'], keep = !!s.outline;
        if (a == null) throw new Error('Part ' + p.id + ': a shape axis is x, y or z.');
        const P = ccw(fillet(profile(s.outline || s.cutout)));
        const sp = s.span ? s.span.map(parseLen).sort((x, y) => x - y) : [big.min[a], big.max[a]];
        const [ua, va] = plAxes(a);
        // ease: { roundover | chamfer: r, faces }: the profile's edges eased where they meet the faces
        // across the axis (both by default), following every curve and corner the profile has
        const E = s.ease ? { r: parseLen(s.ease.roundover != null ? s.ease.roundover : s.ease.chamfer), round: s.ease.roundover != null } : null;
        if (E) {
          const names = [].concat(s.ease.faces || 'both'), sides = new Set();
          for (const nm of names) {
            if (nm === 'both') { sides.add(-1); sides.add(1); continue; }
            const f = FACES[nm];
            if (!f || f[0] !== a) throw new Error('Part ' + p.id + ': ease faces for a profile seen along ' + 'xyz'[a] + ' are ' + Object.keys(FACES).filter(k => FACES[k][0] === a).join(' and ') + ', or both.');
            sides.add(f[1]);
          }
          E.planes = [...sides].map(sg => ({ sg, at: sg < 0 ? Math.max(sp[0], blank.min[a]) : Math.min(sp[1], blank.max[a]) }));
          E.inset = h => h >= E.r ? 0 : E.round ? E.r - Math.sqrt(Math.max(0, E.r * E.r - (E.r - h) * (E.r - h))) : E.r - h;
        }
        const eased = q => {
          if (!E) return false;
          for (const pl of E.planes) {
            const h = (q[a] - pl.at) * -pl.sg;   // depth in from that face
            if (h < 0 || h >= E.r) continue;
            if (edgeDist([q[ua], q[va]], P.pts) < E.inset(h)) return true;
          }
          return false;
        };
        let region = boundaryBox(P, a, sp[0], sp[1], blank);
        if (E && region) for (const k of [ua, va]) { region.min[k] = Math.max(blank.min[k], region.min[k] - E.r); region.max[k] = Math.min(blank.max[k], region.max[k] + E.r); }
        out.push({
          kind: keep ? 'outline' : 'cutout', keep, axis: a, span: sp, prof: P, tool, region, vary: E ? [0, 1, 2] : [ua, va], src: s, ease: E,
          removes: q => {
            const inSpan = q[a] > sp[0] && q[a] < sp[1], inside = inPoly([q[ua], q[va]], P.pts);
            if (inSpan && inside !== keep) return true;
            return eased(q);
          },
          cutter() {
            if (!E) {
              if (!keep) return prismPolys(P, a, sp[0], sp[1]);
              const slab = { min: big.min.slice(), max: big.max.slice() }; slab.min[a] = Math.max(sp[0], big.min[a]); slab.max[a] = Math.min(sp[1], big.max[a]);
              return csgSubtract(boxPolys(slab), prismPolys(P, a, slab.min[a] - 0.5, slab.max[a] + 0.5));
            }
            // rings from one end to the other: square ends run past the part, eased ends step in
            // (out, for a cutout) along the round-over's quarter circle or the chamfer's line
            const sgn = keep ? 1 : -1, steps = E.round ? 8 : 1;
            const end = (sg) => {
              const pl = E.planes.find(x => x.sg === sg), base = sg < 0 ? Math.max(sp[0], big.min[a]) : Math.min(sp[1], big.max[a]);
              if (!pl) return [{ s: base + sg * 0.5, d: 0 }];
              const rs = [];
              if (!keep) rs.push({ s: pl.at + sg * 0.5, d: -E.r });
              for (let k = 0; k <= steps; k++) { const h = E.r * k / steps; rs.push({ s: pl.at - sg * h, d: sgn * E.inset(h) }); }
              return rs;
            };
            const rings = end(-1).concat(end(1).reverse());
            const ids = {}, sid = (i, j) => { const key = P.sid[i] + '|' + (j < rings.length / 2 ? 0 : 1) + '|' + (Math.abs(rings[j].d) + Math.abs(rings[j + 1].d) > 0 ? 1 : 0); return ids[key] || (ids[key] = ++SID); };
            const body = loftPolys(P, a, rings, sid);
            if (!keep) return body;
            const slab = { min: big.min.slice(), max: big.max.slice() }; slab.min[a] = Math.max(sp[0], big.min[a]); slab.max[a] = Math.min(sp[1], big.max[a]);
            return csgSubtract(boxPolys(slab), body);
          }
        });
      } else if (s.splay) {
        // a leg splayed in two directions: a straight stick of section [w, d] hanging from `top`
        // ([x, y] on the blank's top face), its foot moved out by the two sight-line angles (as a
        // bevel gauge reads them in the front and side views), top and foot cut level
        const ang = [].concat(s.splay).map(Number), tx = Math.tan((ang[0] || 0) * Math.PI / 180), ty = Math.tan((ang[1] || 0) * Math.PI / 180);
        const sec = (s.section || [blank.max[0] - blank.min[0], blank.max[1] - blank.min[1]]).map(parseLen);
        const ul = Math.hypot(tx, ty, 1), u = [tx / ul, ty / ul, -1 / ul];
        const X = [1, 0, 0], ux = dot3(X, u), e1n = [1 - ux * u[0], -ux * u[1], -ux * u[2]], e1l = Math.hypot(...e1n), e1 = e1n.map(v => v / e1l);
        const e2 = [e1[1] * u[2] - e1[2] * u[1], e1[2] * u[0] - e1[0] * u[2], e1[0] * u[1] - e1[1] * u[0]];
        const hx = Math.abs(e1[0]) * sec[0] / 2 + Math.abs(e2[0]) * sec[1] / 2, hy = Math.abs(e1[1]) * sec[0] / 2 + Math.abs(e2[1]) * sec[1] / 2;
        const T = s.top ? [parseLen(s.top[0]), parseLen(s.top[1]), blank.max[2]] : [tx >= 0 ? blank.min[0] + hx : blank.max[0] - hx, ty >= 0 ? blank.min[1] + hy : blank.max[1] - hy, blank.max[2]];
        const H = blank.max[2] - blank.min[2], len = H / -u[2];
        out.push({
          kind: 'splay', keep: true, axis: 2, span: [blank.min[2], blank.max[2]], angles: [ang[0] || 0, ang[1] || 0], section: sec, top: T, dir: u, e1, e2, length: len,
          stock: len + (Math.abs(e1[2]) * sec[0] + Math.abs(e2[2]) * sec[1]) / -u[2], tool: tool || 'tablesaw', region: { min: blank.min.slice(), max: blank.max.slice() }, vary: [0, 1, 2], src: s,
          removes: q => { const r = sub3(q, T); return Math.abs(dot3(r, e1)) > sec[0] / 2 || Math.abs(dot3(r, e2)) > sec[1] / 2; },
          cutter: () => csgSubtract(boxPolys(big), stickPolys(T, u, e1, e2, sec[0], sec[1], -2 / -u[2], len + 2 / -u[2]))
        });
      } else if (s.lathe) {
        const a = AXN[s.axis || 'z'];
        if (a == null) throw new Error('Part ' + p.id + ': a lathe axis is x, y or z.');
        const [ua, va] = plAxes(a);
        const c = s.center ? s.center.map(parseLen) : [(blank.min[ua] + blank.max[ua]) / 2, (blank.min[va] + blank.max[va]) / 2];
        const raw = profile(s.lathe, true), first = raw.pts[0], last = raw.pts[raw.pts.length - 1];
        const lo = Math.min(first[1], last[1]), hi = Math.max(first[1], last[1]);
        // close along the axis, a little past each end so the cutter opens cleanly
        const dir = last[1] >= first[1] ? 1 : -1;
        const pts = [[0, first[1] - dir * 0.05], [first[0], first[1] - dir * 0.05]].concat(raw.pts, [[last[0], last[1] + dir * 0.05], [0, last[1] + dir * 0.05]]);
        const sid = [++SID, raw.sid[0] || ++SID].concat(raw.sid.slice(0, -1).map(x => x || ++SID), [++SID, ++SID, ++SID]);
        const P = ccw({ pts, sid, nodes: raw.nodes, arcs: raw.arcs, fil: [], curves: raw.curves });
        const region = { min: blank.min.slice(), max: blank.max.slice() }; region.min[a] = Math.max(lo, blank.min[a]); region.max[a] = Math.min(hi, blank.max[a]);
        out.push({
          kind: 'lathe', keep: true, axis: a, span: [lo, hi], prof: P, center: c, tool: tool || 'lathe', region, vary: [0, 1, 2], src: s,
          removes: q => {
            if (q[a] <= lo || q[a] >= hi) return false;
            return !inPoly([Math.hypot(q[ua] - c[0], q[va] - c[1]), q[a]], P.pts);
          },
          cutter() {
            const slab = { min: big.min.slice(), max: big.max.slice() }; slab.min[a] = lo; slab.max[a] = hi;
            return csgSubtract(boxPolys(slab), lathePolys(P, a, c));
          }
        });
      } else {
        // edge treatments: one small cutout along each edge of the blank
        const r = parseLen(s.roundover != null ? s.roundover : s.chamfer), round = s.roundover != null;
        const ext = [0, 1, 2].map(k => blank.max[k] - blank.min[k]);
        for (const [[fa, sa], [fb, sb]] of edgeList(s.edges, ext)) {
          const a = 3 - fa - fb, [ua, va] = plAxes(a);
          const fu = ua === fa ? sa : sb, fv = va === fa ? sa : sb;   // which side of u and v the edge is on
          const C = [fu > 0 ? blank.max[ua] : blank.min[ua], fv > 0 ? blank.max[va] : blank.min[va]];
          const iu = -fu, iv = -fv, o = 0.05;   // inward along u and v; o: past the face so the cut opens
          const A = [C[0] + iu * r, C[1]], B = [C[0], C[1] + iv * r];
          let spec;
          if (round) spec = [[A[0], C[1] - iv * o], [C[0] - iu * o, C[1] - iv * o], [C[0] - iu * o, B[1]], B, { arc: A, center: [C[0] + iu * r, C[1] + iv * r] }];
          else spec = [[A[0], C[1] - iv * o], [C[0] - iu * o, C[1] - iv * o], [C[0] - iu * o, B[1]], B, A];
          const P = ccw(profile(spec));
          const sp = [blank.min[a] - 1, blank.max[a] + 1];
          const region = { min: blank.min.slice(), max: blank.max.slice() };
          region.min[ua] = Math.max(blank.min[ua], Math.min(C[0], A[0])); region.max[ua] = Math.min(blank.max[ua], Math.max(C[0], A[0]));
          region.min[va] = Math.max(blank.min[va], Math.min(C[1], B[1])); region.max[va] = Math.min(blank.max[va], Math.max(C[1], B[1]));
          out.push({
            kind: round ? 'roundover' : 'chamfer', keep: false, axis: a, span: sp, prof: P, size: r, edge: [[fa, sa], [fb, sb]], tool: tool || (round ? 'router' : 'plane'), region, vary: [ua, va], src: s,
            removes: q => inPoly([q[ua], q[va]], P.pts),
            cutter: () => prismPolys(P, a, sp[0], sp[1])
          });
        }
      }
    }
    for (const sh of out) { const f = sh.cutter; let memo = null; sh.cutter = () => memo || (memo = f()); }
    return out;
  }

  // part coordinates <-> world, for one copy
  function toWorldPt(q, inst) {
    let p = q.slice();
    if (inst.mirror === 'x') p[0] = -p[0];
    if (inst.mirror === 'y') p[1] = -p[1];
    p = rotPt(p, inst.rot);
    const at = inst.at || [0, 0, 0];
    return [p[0] + at[0], p[1] + at[1], p[2] + at[2]];
  }
  function toLocalPt(q, inst) {
    const at = inst.at || [0, 0, 0];
    const p = rotPt([q[0] - at[0], q[1] - at[1], q[2] - at[2]], -(inst.rot || 0));
    if (inst.mirror === 'x') p[0] = -p[0];
    if (inst.mirror === 'y') p[1] = -p[1];
    return p;
  }
  function worldPolys(polys, inst) {
    const flipIt = inst.mirror === 'x' || inst.mirror === 'y';
    const out = [];
    for (const P of polys) { let v = P.v.map(q => toWorldPt(q, inst)); if (flipIt) v = v.reverse(); const Q = poly(v, P.s); if (Q) out.push(Q); }
    return out;
  }
  // does a copy's shaping remove the wood at world point q? (tenons are never trimmed)
  function shapedAway(shp, q, tenons) {
    if (!shp) return false;
    if (tenons && tenons.some(t => inside(q, t))) return false;
    const l = toLocalPt(q, shp.inst);
    return shp.list.some(sh => sh.removes(l));
  }

  // The lattice the checks use: the blank's own planes, plus planes every 1/16" (1/8", 1/4" ... on
  // long curves) through the part of the blank each shape changes, at the same world positions for
  // every part. A cell is wood when its centre is; a cell the shape's boundary crosses is an edge cell.
  function shapedCells(S) {
    const base = S.base, shp = S.shp, G = [base.xs.slice(), base.ys.slice(), base.zs.slice()];
    const regions = [];
    for (const sh of shp.list) {
      if (!sh.region) continue;
      const R = inter(xformAABB(sh.region, shp.inst), base.bbox); if (!R) continue;
      regions.push({ sh, R });
      for (const la of sh.vary) {
        const wa = axisAfterRot(la, shp.inst.rot), lo = R.min[wa], hi = R.max[wa];
        let h = 1 / 16; while ((hi - lo) / h > 96) h *= 2;
        G[wa].push(lo, hi);
        for (let k = Math.ceil(lo / h - 1e-9); k * h < hi - 1e-9; k++) G[wa].push(k * h);
      }
    }
    const C = G.map((g, a) => uniq(g).filter(v => v >= base.bbox.min[a] - EPS && v <= base.bbox.max[a] + EPS));
    const nx = C[0].length - 1, ny = C[1].length - 1, nz = C[2].length - 1;
    // which base cell each lattice step falls in
    const map = C.map((g, a) => { const bg = [base.xs, base.ys, base.zs][a], out = []; let j = 0; for (let i = 0; i < g.length - 1; i++) { const m = (g[i] + g[i + 1]) / 2; while (j < bg.length - 2 && bg[j + 1] <= m) j++; out.push(m > bg[0] && m < bg[bg.length - 1] ? j : -1); } return out; });
    const grid = new Uint8Array(Math.max(0, nx * ny * nz)), edge = new Uint8Array(grid.length);
    const tenons = S.tenons;
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
      const bi = map[0][i], bj = map[1][j], bk = map[2][k];
      if (bi < 0 || bj < 0 || bk < 0) continue;
      const o = base.occ(bi, bj, bk); if (!o) continue;
      const lo = [C[0][i], C[1][j], C[2][k]], hi = [C[0][i + 1], C[1][j + 1], C[2][k + 1]];
      const c = [0, 1, 2].map(a => (lo[a] + hi[a]) / 2 + JIT[a]);
      const g = (i * ny + j) * nz + k;
      if (!shapedAway(shp, c, tenons)) grid[g] = o;
      if (o === 2) continue;
      // an edge cell: some corner is on the other side of a shape's boundary
      const inR = regions.some(r => lo.every((v, a) => v < r.R.max[a] + EPS) && hi.every((v, a) => v > r.R.min[a] - EPS));
      if (!inR) continue;
      const here = !grid[g];
      for (let m = 0; m < 8 && !edge[g]; m++) {
        const q = [0, 1, 2].map(a => (m >> a) & 1 ? hi[a] - 1e-4 : lo[a] + 1e-4);
        if (shapedAway(shp, q, tenons) !== here) edge[g] = 1;
      }
    }
    const occ = (i, j, k) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) ? 0 : grid[(i * ny + j) * nz + k];
    // cells, merged along the most divided axis where they are plain wood
    const N = [nx, ny, nz], m = N.indexOf(Math.max(...N)), o1 = (m + 1) % 3, o2 = (m + 2) % 3, cells = [];
    const id = (q) => (q[0] * ny + q[1]) * nz + q[2];
    for (let i1 = 0; i1 < N[o1]; i1++) for (let i2 = 0; i2 < N[o2]; i2++) {
      let run = null;
      const flush = () => { if (run) cells.push(run); run = null; };
      for (let im = 0; im < N[m]; im++) {
        const q = [0, 0, 0]; q[m] = im; q[o1] = i1; q[o2] = i2;
        const g = id(q), v = grid[g];
        if (!v) { flush(); continue; }
        const lo = [C[0][q[0]], C[1][q[1]], C[2][q[2]]], hi = [C[0][q[0] + 1], C[1][q[1] + 1], C[2][q[2] + 1]];
        const e = !!edge[g], t = v === 2;
        if (run && !e && !run.edge && run.tenon === t) { run.max[m] = hi[m]; continue; }
        flush(); run = { min: lo, max: hi, tenon: t, edge: e };
        if (e) flush();
      }
      flush();
    }
    return { xs: C[0], ys: C[1], zs: C[2], nx, ny, nz, occ, cells };
  }

  // the exact surface: the blank's faces, less each shape's cutter, then its crease lines
  function shapedMesh(base, shp, tenons) {
    let polys = [];
    for (const q of boxSurface(base).quads) { const P = poly(q.v, null); if (P) polys.push(P); }
    for (const sh of shp.list) {
      if (!sh.region || !base.bbox) continue;
      let cut = worldPolys(sh.cutter(), shp.inst);
      if (!inter(bboxPolys(cut) || base.bbox, grow3(base.bbox, 1e-3))) continue;
      for (const t of tenons) cut = csgSubtract(cut, boxPolys(grow3(t, 1e-4)));
      polys = csgSubtract(polys, cut);
    }
    // snap, weld, and drop slivers. Two cutters that meet at a point (an arc's apex, a rabbet ending on a
    // bevelled outline) can miss each other by a few ten-thousandths, which left a hairline slit two
    // faces wide that no export reads as closed. Corners closer than WELD become one.
    const sn = v => Math.round(v * 1e5) / 1e5, WELD = 1e-3, wgrid = new Map();
    const weld = q => {
      const c = q.map(x => Math.floor(x / WELD));
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++)
        for (const r of wgrid.get((c[0] + i) + ',' + (c[1] + j) + ',' + (c[2] + k)) || []) if (Math.abs(r[0] - q[0]) <= WELD && Math.abs(r[1] - q[1]) <= WELD && Math.abs(r[2] - q[2]) <= WELD) return r;
      const key = c.join(','); (wgrid.get(key) || wgrid.set(key, []).get(key)).push(q); return q;
    };
    const out = [];
    for (const P of polys) {
      const v = [];
      for (const q of P.v) { const s = weld(q.map(sn)); if (!v.length || len3(sub3(s, v[v.length - 1])) > 1e-6) v.push(s); }
      while (v.length > 2 && len3(sub3(v[0], v[v.length - 1])) < 1e-6) v.pop();
      if (v.length < 3) continue;
      const Q = poly(v, P.s); if (!Q || polyArea(v) < 1e-8) continue;
      Q.n = P.n; Q.w = dot3(P.n, v[0]); out.push(Q);
    }
    sealJunctions(out);
    return { polys: out, lines: meshLines(out) };
  }
  // BSP cutting leaves T-junctions: a corner of one polygon sitting partway along an edge of its
  // neighbour. On screen that is a hairline seam; to any tool that wants a closed solid (STL, Hew,
  // SketchUp, volumes) the part leaks. Add each such corner into the edge it sits on, so every edge
  // of the surface is shared by exactly two polygons. Vertices are already snapped to 1e-5".
  function hasStraightCorner(V) {
    for (let i = 0; i < V.length; i++) {
      const a = V[(i + V.length - 1) % V.length], b = V[i], c = V[(i + 1) % V.length], u = sub3(b, a), w = sub3(c, b);
      const x = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      if (len3(x) <= 1e-6 * len3(u) * len3(w)) return true;   // turns by under a millionth of a radian
    }
    return false;
  }
  // edges of a solid's rendered surface used once (or with mismatched winding): 0 for a closed solid
  function openEdges(S) {
    const s = surface(S), E = new Map(), k = v => v.map(x => Math.round(x * 1e5)).join(',');
    const polys = s.quads.map(q => q.v).concat(s.tris.map(t => t.v));
    for (const P of polys) for (let i = 0; i < P.length; i++) {
      const a = k(P[i]), b = k(P[(i + 1) % P.length]);
      if (a === b) continue;
      const key = a < b ? a + '|' + b : b + '|' + a;
      E.set(key, (E.get(key) || 0) + (a < b ? 1 : -1));
    }
    let open = 0;
    for (const v of E.values()) if (v !== 0) open++;
    return open;
  }
  function sealJunctions(polys) {
    const CELL = 0.25, key = (i, j, k) => i + ',' + j + ',' + k, grid = new Map(), seen = new Set(), pts = [];
    for (const P of polys) for (const q of P.v) {
      const id = q.join(',');
      if (seen.has(id)) continue;
      seen.add(id); pts.push(q);
      const k = key(Math.floor(q[0] / CELL), Math.floor(q[1] / CELL), Math.floor(q[2] / CELL));
      (grid.get(k) || grid.set(k, []).get(k)).push(q);
    }
    for (const P of polys) {
      const V = P.v, out = [];
      let added = false;
      for (let i = 0; i < V.length; i++) {
        const a = V[i], b = V[(i + 1) % V.length], d = sub3(b, a), L2 = dot3(d, d);
        out.push(a);
        if (L2 < 1e-12) continue;
        const lo = [0, 1, 2].map(k => Math.floor((Math.min(a[k], b[k]) - 1e-5) / CELL)), hi = [0, 1, 2].map(k => Math.floor((Math.max(a[k], b[k]) + 1e-5) / CELL));
        const on = [];
        for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
          for (const q of grid.get(key(x, y, z)) || []) {
            const t = dot3(sub3(q, a), d) / L2;
            if (t <= 1e-7 || t >= 1 - 1e-7) continue;
            const off = sub3(q, [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t]);
            if (dot3(off, off) < 1e-6) on.push({ q, t });
          }
        }
        if (on.length) { on.sort((m, n) => m.t - n.t); for (const o of on) out.push(o.q); added = true; }
      }
      if (added) { P.v = out; P.sealed = true; }
    }
  }
  const len3 = a => Math.hypot(a[0], a[1], a[2]);
  function polyArea(v) { let n = [0, 0, 0]; for (let i = 1; i < v.length - 1; i++) { const a = sub3(v[i], v[0]), b = sub3(v[i + 1], v[0]); n = [n[0] + a[1] * b[2] - a[2] * b[1], n[1] + a[2] * b[0] - a[0] * b[2], n[2] + a[0] * b[1] - a[1] * b[0]]; } return len3(n) / 2; }
  // every polygon edge, gathered by the line it lies on and cut into spans, each with the polygons
  // on it. A span is a crease where two of them turn away from each other (not the facets of one curve).
  function meshLines(polys) {
    // lines are found by tolerance, not by an exact key: the short edges BSP splits off carry a
    // direction good to only a few decimals
    const buckets = new Map(), lines = [];
    const opts = (v, cell, tol) => { const f = v / cell, i = Math.floor(f), r = f - i, o = [i]; if (r < tol / cell) o.push(i - 1); if (r > 1 - tol / cell) o.push(i + 1); return o; };
    const keysOf = (vals, cells, tols) => { let ks = ['']; vals.forEach((v, k) => { const os = opts(v, cells[k], tols[k]); ks = ks.flatMap(x => os.map(o => x + o + ',')); }); return ks; };
    const distTo = (p, L) => { const d = sub3(p, L.o), t = dot3(d, L.u); return len3(sub3(d, L.u.map(x => x * t))); };
    const CELLS = [0.05, 0.05, 0.05, 0.1, 0.1, 0.1], TOLS = [0.01, 0.01, 0.01, 0.02, 0.02, 0.02];
    polys.forEach((P, pi) => {
      for (let i = 0; i < P.v.length; i++) {
        const a = P.v[i], b = P.v[(i + 1) % P.v.length], d = sub3(b, a), l = len3(d);
        if (l < 1e-6) continue;
        let u = d.map(x => x / l);
        const f = u.findIndex(x => Math.abs(x) > 1e-6); if (u[f] < 0) u = u.map(x => -x);
        const o = sub3(a, u.map(x => x * dot3(a, u))), vals = u.concat(o);
        let L = null;
        for (const k of keysOf(vals, CELLS, TOLS)) {
          for (const c of buckets.get(k) || []) if (Math.abs(dot3(c.u, u)) > 1 - 1e-5 && distTo(a, c) < 2e-4 && distTo(b, c) < 2e-4) { L = c; break; }
          if (L) break;
        }
        if (!L) {
          L = { u, o, segs: [] }; lines.push(L);
          const k = vals.map((v, j) => Math.floor(v / CELLS[j])).join(',') + ',';
          (buckets.get(k) || buckets.set(k, []).get(k)).push(L);
        }
        const ta = dot3(sub3(a, L.o), L.u), tb = dot3(sub3(b, L.o), L.u);
        L.segs.push({ t0: Math.min(ta, tb), t1: Math.max(ta, tb), p: pi });
      }
    });
    const spans = [];
    for (const L of lines) {
      const ts = uniq(L.segs.flatMap(s => [s.t0, s.t1]));
      for (let i = 0; i < ts.length - 1; i++) {
        const m = (ts[i] + ts[i + 1]) / 2, ps = [];
        for (const s of L.segs) if (s.t0 < m && s.t1 > m && !ps.includes(s.p)) ps.push(s.p);
        if (ps.length < 2) continue;
        let crease = false;
        for (let x = 0; x < ps.length && !crease; x++) for (let y = x + 1; y < ps.length; y++) {
          const A = polys[ps[x]], B = polys[ps[y]];
          if (A.s && A.s === B.s) continue;
          if (dot3(A.n, B.n) < 0.99995) { crease = true; break; }
        }
        spans.push({ a: L.o.map((v, k) => v + L.u[k] * ts[i]), b: L.o.map((v, k) => v + L.u[k] * ts[i + 1]), ps, crease, t0: ts[i], t1: ts[i + 1], key: L });
      }
    }
    return spans;
  }
  // Shaped meshes and lattices by what they are cut from. One run normalizes the same plan several
  // times (the check, the drawings, the exploded view, the review worksheet against the base plan),
  // and a reeded door's 80 cutters take seconds to cut each time. Only read, never changed, by callers.
  const shapedCache = new Map(), SHAPED_CACHE = 256;
  function cached(key, make) {
    if (key == null) return make();
    if (shapedCache.has(key)) return shapedCache.get(key);
    if (shapedCache.size >= SHAPED_CACHE) shapedCache.clear();
    const v = make(); shapedCache.set(key, v); return v;
  }
  // like: the part's own solid, when this copy is just that solid placed (no mortises of its own yet)
  function shapedSolid(adds, cuts, tenons, shp, like) {
    const base = boxSolid(adds, cuts, tenons);
    const S = { shaped: true, base, shp, tenons };
    const key = shp.list.key == null ? null : shp.list.key + '|' + JSON.stringify([adds, cuts, tenons, shp.inst]);
    if (like && like.mesh && base.bbox) {
      const flipIt = shp.inst.mirror === 'x' || shp.inst.mirror === 'y';
      const polys = like.mesh.polys.map(P => { let v = P.v.map(q => toWorldPt(q, shp.inst)); if (flipIt) v.reverse(); const n = rotPt([shp.inst.mirror === 'x' ? -P.n[0] : P.n[0], shp.inst.mirror === 'y' ? -P.n[1] : P.n[1], P.n[2]], shp.inst.rot); return { v, n, w: dot3(n, v[0]), s: P.s }; });
      S.mesh = { polys, lines: like.mesh.lines.map(l => Object.assign({}, l, { a: toWorldPt(l.a, shp.inst), b: toWorldPt(l.b, shp.inst) })) };
    } else S.mesh = base.bbox ? cached(key && 'mesh|' + key, () => shapedMesh(base, shp, tenons)) : { polys: [], lines: [] };
    S.bbox = bboxPolys(S.mesh.polys);
    if (S.bbox) S.bbox = { min: S.bbox.min.map(v => Math.round(v * 1e6) / 1e6), max: S.bbox.max.map(v => Math.round(v * 1e6) / 1e6) };
    S.blank = base.bbox;
    let lat = null;
    const L = () => lat || (lat = S.bbox ? cached(key && 'cells|' + key, () => shapedCells(S)) : { xs: [], ys: [], zs: [], nx: 0, ny: 0, nz: 0, occ: () => 0, cells: [] });
    for (const k of ['xs', 'ys', 'zs', 'nx', 'ny', 'nz', 'occ', 'cells']) Object.defineProperty(S, k, { get: () => L()[k], enumerable: false });
    return S;
  }
  function solid(adds, cuts, tenons, shp, like) {
    return shp && shp.list && shp.list.length ? shapedSolid(adds, cuts || [], tenons || [], shp, like) : boxSolid(adds, cuts, tenons);
  }
  // Surface for rendering. Box solids: quads {n: [axis, sign], v: [4 pts]}. Shaped solids: tris
  // {n: [x, y, z] unit normal, v: [3 pts], s: surface id}. Both: crease edges [[p, q], ...].
  function surface(S) {
    if (!S.shaped) { const r = boxSurface(S); r.tris = []; return r; }
    if (S._surf) return S._surf;
    const tris = [];
    for (const P of S.mesh.polys) {
      // a polygon with corners partway along a straight edge (sealed T-junctions, BSP splits) gets a
      // fan from its centre, which keeps every triangle real; a fan from a corner would lay triangles
      // of zero area along those edges
      if (P.v.length > 3 && (P.sealed || hasStraightCorner(P.v))) {
        const c = P.v.reduce((s, v) => [s[0] + v[0], s[1] + v[1], s[2] + v[2]], [0, 0, 0]).map(x => x / P.v.length);
        for (let i = 0; i < P.v.length; i++) tris.push({ n: P.n, v: [c, P.v[i], P.v[(i + 1) % P.v.length]], s: P.s });
      } else for (let i = 1; i < P.v.length - 1; i++) tris.push({ n: P.n, v: [P.v[0], P.v[i], P.v[i + 1]], s: P.s });
    }
    const edges = mergeSpans(S.mesh.lines.filter(l => l.crease));
    return (S._surf = { quads: [], tris, edges });
  }
  function mergeSpans(spans) {
    const by = new Map(), out = [];
    for (const s of spans) { const g = by.get(s.key) || []; g.push(s); by.set(s.key, g); }
    for (const g of by.values()) {
      g.sort((p, q) => p.t0 - q.t0);
      let cur = null;
      for (const s of g) { if (cur && Math.abs(s.t0 - cur.t1) < 1e-7) { cur.t1 = s.t1; cur.b = s.b; } else { if (cur) out.push([cur.a, cur.b]); cur = { t0: s.t0, t1: s.t1, a: s.a, b: s.b }; } }
      if (cur) out.push([cur.a, cur.b]);
    }
    return out;
  }
  // What a shaped solid shows a viewer looking along -d (d points at the viewer): its faces that turn
  // toward the viewer, grouped into flat faces and curved surfaces, each with its depth along d (larger
  // is nearer) and the lines drawn on it: creases, and the outline where the surface turns away.
  function faces(S, d) {
    const M = S.mesh, groups = new Map(), gOf = [];
    M.polys.forEach((P, i) => {
      const f = dot3(P.n, d);
      if (f <= 1e-6) { gOf[i] = null; return; }
      const key = P.s ? 's' + P.s : 'p' + P.n.map(x => x.toFixed(3)).join(',') + '|' + P.w.toFixed(4);
      let G = groups.get(key);
      if (!G) groups.set(key, G = { polys: [], norms: [], edges: [], depth: 0, area: 0, n: P.n, flat: !P.s, w: P.w });
      const c = P.v.reduce((s, v) => [s[0] + v[0], s[1] + v[1], s[2] + v[2]], [0, 0, 0]).map(x => x / P.v.length), ar = polyArea(P.v);
      G.depth += dot3(c, d) * ar; G.area += ar; G.polys.push(P.v); G.norms.push(P.n); gOf[i] = G;
    });
    for (const G of groups.values()) G.depth /= G.area || 1;
    for (const l of M.lines) {
      const facing = l.ps.filter(i => gOf[i]);
      if (!facing.length) continue;
      if (!l.crease && facing.length === l.ps.length) continue;
      // a line on a flat face seen edge-on adds nothing
      const g = facing.map(i => gOf[i]).sort((a, b) => b.depth - a.depth)[0];
      g.edges.push([l.a, l.b]);
    }
    return [...groups.values()];
  }

  // ---------- model expansion ----------
  function num3(a) { return a ? a.map(parseLen) : [0, 0, 0]; }
  // Sutherland-Hodgman: a polygon of { p, s } (s = the edge arriving at p) clipped to a rectangle;
  // edges along the rectangle get s = 'R'
  function clipRect(poly, lo, hi) {
    let out = poly;
    for (const [k, v, sg] of [[0, lo[0], 1], [0, hi[0], -1], [1, lo[1], 1], [1, hi[1], -1]]) {
      const inp = out; out = [];
      if (!inp.length) break;
      const ins = q => (q[k] - v) * sg >= -1e-9;
      for (let i = 0; i < inp.length; i++) {
        const c = inp[(i - 1 + inp.length) % inp.length], d = inp[i];
        const cut = () => { const t = (v - c.p[k]) / (d.p[k] - c.p[k]); return [c.p[0] + (d.p[0] - c.p[0]) * t, c.p[1] + (d.p[1] - c.p[1]) * t]; };
        if (ins(d.p)) { if (!ins(c.p)) out.push({ p: cut(), s: 'R' }); out.push(d); }
        else if (ins(c.p)) out.push({ p: cut(), s: d.s });
      }
    }
    return out.filter((q, i) => len2(sub2(q.p, out[(i - 1 + out.length) % out.length].p)) > 1e-7);
  }

  // Every angle and radius a shaped part needs written on its drawings and in its cut list, in part
  // coordinates. For each outline or cutout: the corners where two straight edges meet at anything
  // but a right angle, the angles its straight edges make where they leave the blank's edges (the
  // material's own angle, as the saw or plane sets it), each arc with its radius, rise over chord and
  // centre, and each free curve with the points it passes through. Turnings give their diameters,
  // edge treatments their sizes.
  //   -> { angles: [{ axis, at, deg, r1, r2, bend, ext (which ray carries an edge on past a bend), reach }], arcs: [{ axis, r, rv, circle, c, mid, a, b, rise, chord, sweep, fillet }],
  //        curves: [{ axis, pts }], turned: [{ axis, d, center, beads: [{ r, mid, rise, chord, cove }] }], eased: [{ kind, size, edges }], notes: [text] }
  // (2D points are in the shape's own [u, v], the plan axes other than `axis`; at3() lifts one.)
  function measures(p) {
    const out = { angles: [], arcs: [], curves: [], turned: [], eased: [], splay: [], notes: [] };
    const loc = p.local || {}, shapes = loc.shapes || [];
    if (!shapes.length) return out;
    const body = loc.adds.filter(a => !loc.tenons.includes(a)), blank = unionBox(body.length ? body : loc.adds);
    const DEG = 180 / Math.PI, square = d => Math.abs(d - 90) < 0.05 || d < 0.05;
    const seen = [];
    let curTurn = 0;   // angles of a turned profile are true in its own plane, not in any plan view
    const addAngle = (A) => {
      if (curTurn) A.turn = curTurn;
      if (square(A.deg)) return;
      if (seen.some(q => q.axis === A.axis && len2(sub2(q.at, A.at)) < 1e-3 && Math.abs(q.deg - A.deg) < 0.05)) return;
      seen.push(A); out.angles.push(A);
    };
    for (const sh of shapes) {
      if (sh.kind === 'roundover' || sh.kind === 'chamfer') {
        out.eased.push({ kind: sh.kind, size: sh.size, edges: [].concat(sh.src.edges || 'all') });
        continue;
      }
      if (sh.kind === 'splay') {
        // the sight-line angles, drawn where the stick leaves the top in the front and side views
        const [ax2, ay2] = sh.angles, H = sh.span[1] - sh.span[0];
        if (ax2) addAngle({ axis: 1, at: [sh.top[0], sh.top[2]], deg: Math.abs(ax2), r1: [0, -1], r2: [Math.tan(ax2 * Math.PI / 180), -1].map((v, k, q) => v / Math.hypot(...q)), bend: true, ext: 1, reach: H * 0.5, splay: true });
        if (ay2) addAngle({ axis: 0, at: [sh.top[1], sh.top[2]], deg: Math.abs(ay2), r1: [0, -1], r2: [Math.tan(ay2 * Math.PI / 180), -1].map((v, k, q) => v / Math.hypot(...q)), bend: true, ext: 1, reach: H * 0.5, splay: true });
        out.splay.push({ angles: sh.angles, section: sh.section, stock: sh.stock });
        continue;
      }
      const P = sh.prof, ax = sh.axis;
      if (sh.ease) out.eased.push({ kind: sh.ease.round ? 'roundover' : 'chamfer', size: sh.ease.r, edges: [sh.src.ease.faces ? [].concat(sh.src.ease.faces).join(' and ') + ' profile' : 'profile'] });
      if (sh.kind === 'lathe') {
        const ds = [...new Set(P.nodes.map(q => +(2 * q[0]).toFixed(4)))].sort((x, y) => y - x);
        // beads, coves and rounded ends: arcs in the [radius, along] profile
        const beads = P.arcs.filter(A => A.sweep != null).map(A => ({ r: A.r, mid: A.mid, rise: A.r * (1 - Math.cos(A.sweep / 2)), chord: 2 * A.r * Math.sin(Math.min(A.sweep, Math.PI) / 2), cove: A.mid[0] < (A.a[0] + A.b[0]) / 2 - 1e-6 }));
        out.turned.push({ axis: ax, d: ds, center: sh.center, beads });
        continue;
      }
      const unit = d => { const l = len2(d) || 1; return [d[0] / l, d[1] / l]; };
      const [ua, va] = plAxes(ax);
      let lo = [blank.min[ua], blank.min[va]], hi = [blank.max[ua], blank.max[va]];
      curTurn = sh.turn || 0;
      if (curTurn) {
        // a turned profile: the blank as it lies across the profile's own (turned) frame
        const cs = []; for (const x of [blank.min[0], blank.max[0]]) for (const y of [blank.min[1], blank.max[1]]) for (const z of [blank.min[2], blank.max[2]]) cs.push(sh.toFrame([x, y, z]));
        lo = [Math.min(...cs.map(c => c[ua])), Math.min(...cs.map(c => c[va]))]; hi = [Math.max(...cs.map(c => c[ua])), Math.max(...cs.map(c => c[va]))];
      }
      const inRect = q => q[0] >= lo[0] - 1e-4 && q[0] <= hi[0] + 1e-4 && q[1] >= lo[1] - 1e-4 && q[1] <= hi[1] + 1e-4;
      const keep = sh.kind === 'outline', n = P.pts.length;
      const count = {}; for (let i = 0; i < n; i++) count[P.sid[i]] = (count[P.sid[i]] || 0) + 1;
      const straight = id => id === 'R' || (id != null && count[id] === 1);   // the blank's own edges, or a profile's lines
      // the corners of the part as it is cut, each angle measured in the material. The corners are
      // where the profile, clipped to the blank, turns; the material around each is found by
      // stepping a hair along every direction between the edges that meet there. A corner within
      // 15° of straight (where a taper starts) is given as its bend from straight, a notch as the
      // notch's own angle.
      const solidAt = q => q[0] > lo[0] && q[0] < hi[0] && q[1] > lo[1] && q[1] < hi[1] && inPoly(q, P.pts) === keep;
      const Q = clipRect(P.pts.map((q, i) => ({ p: q, s: P.sid[(i - 1 + n) % n] })), lo, hi), m = Q.length;
      for (let i = 0; i < m; i++) {
        const A = Q[(i - 1 + m) % m], V = Q[i], B = Q[(i + 1) % m];
        const rays = [{ d: unit(sub2(A.p, V.p)), ok: straight(V.s), l: len2(sub2(A.p, V.p)) }, { d: unit(sub2(B.p, V.p)), ok: straight(B.s), l: len2(sub2(B.p, V.p)) }];
        for (let k = 0; k < 2; k++) if (Math.abs(V.p[k] - lo[k]) < 1e-4 || Math.abs(V.p[k] - hi[k]) < 1e-4) for (const sg of [1, -1]) { const d = [0, 0], o = 1 - k; d[o] = sg; rays.push({ d, ok: true, side: true, l: sg > 0 ? hi[o] - V.p[o] : V.p[o] - lo[o] }); }
        for (const r of rays) r.t = Math.atan2(r.d[1], r.d[0]);
        rays.sort((x, y) => x.t - y.t);
        const R = rays.filter((r, k) => !k || r.t - rays[k - 1].t > 1e-6);
        if (R.length > 1 && R[0].t + 2 * Math.PI - R[R.length - 1].t < 1e-6) R.pop();
        // sectors between neighbouring rays, solid or not, merged where the solid runs on
        const sec = R.map((r, k) => { const nx = R[(k + 1) % R.length], t1 = nx.t + (k === R.length - 1 ? 2 * Math.PI : 0), tm = (r.t + t1) / 2; return { a: r, b: nx, sw: t1 - r.t, solid: solidAt([V.p[0] + 1e-3 * Math.cos(tm), V.p[1] + 1e-3 * Math.sin(tm)]) }; });
        if (!sec.some(x => x.solid) || sec.every(x => x.solid)) continue;
        const k0 = sec.findIndex((x, k) => x.solid && !sec[(k - 1 + sec.length) % sec.length].solid);
        for (let j = 0; j < sec.length; j++) {
          const k = (k0 + j) % sec.length; if (!sec[k].solid || (j && sec[(k - 1 + sec.length) % sec.length].solid)) continue;
          let sw = 0, e = k; while (sec[e % sec.length].solid && sw < 2 * Math.PI - 1e-9) { sw += sec[e % sec.length].sw; e++; }
          const ra = sec[k].a, rb = sec[(e - 1) % sec.length].b;
          if (!ra.ok || !rb.ok) continue;
          const mat = sw * DEG;
          let deg = mat > 180 ? 360 - mat : mat, r1 = ra.d, r2 = rb.d;
          const bend = deg > 165;
          let ext = 0;
          if (bend) { deg = 180 - deg; if (ra.side || (!rb.side && ra.l >= rb.l)) { r1 = [-ra.d[0], -ra.d[1]]; ext = 1; } else { r2 = [-rb.d[0], -rb.d[1]]; ext = 2; } }
          addAngle({ axis: ax, at: V.p, deg, r1, r2, bend, ext, reach: Math.min(ra.l, rb.l) });
        }
      }
      for (const A of P.arcs) {
        const e = { axis: ax, turn: curTurn || undefined, r: A.r, rv: A.rv, circle: !!A.circle, c: A.c, mid: A.mid, a: A.a, b: A.b, sweep: A.sweep, fillet: !!A.fillet };
        if (!A.circle && A.sweep != null) { e.chord = 2 * A.r * Math.sin(Math.min(A.sweep, Math.PI) / 2); e.rise = A.r * (1 - Math.cos(A.sweep / 2)); }
        if (A.circle || inRect(A.mid) || (A.a && inRect(A.a)) || (A.b && inRect(A.b))) out.arcs.push(e);
      }
      for (const c of P.curves || []) out.curves.push({ axis: ax, turn: curTurn || undefined, pts: c });
      curTurn = 0;
    }
    // a turned profile's marks can't be drawn in the plan views (they lie in the profile's own,
    // turned plane): they move to their own lists and reach the cut list as notes
    out.turnedMarks = { angles: out.angles.filter(a => a.turn), arcs: out.arcs.filter(a => a.turn), curves: out.curves.filter(a => a.turn) };
    out.angles = out.angles.filter(a => !a.turn); out.arcs = out.arcs.filter(a => !a.turn); out.curves = out.curves.filter(a => !a.turn);
    // what the cut list says about the shape, in shop words
    const F = x => fmt(x), D = d => (Math.round(d * 10) / 10) + '°';
    const radii = [...new Set(out.arcs.filter(a => !a.circle && !a.fillet).map(a => 'R ' + F(a.r) + (a.rise != null && a.r > 12 ? ' (rise ' + F(a.rise) + ' over ' + F(a.chord) + ')' : '')))];
    if (radii.length) out.notes.push((radii.length > 1 ? 'Arcs ' : 'Arc ') + radii.join(', '));
    const fil = [...new Set(out.arcs.filter(a => a.fillet).map(a => 'R ' + F(a.r)))];
    if (fil.length) out.notes.push('Rounded corners ' + fil.join(', '));
    const holes = [...new Set(out.arcs.filter(a => a.circle).map(a => a.rv && Math.abs(a.rv - a.r) > 1e-6 ? F(2 * a.r) + ' × ' + F(2 * a.rv) + ' oval' : '⌀' + F(2 * a.r)))];
    if (holes.length) out.notes.push('Round ' + holes.join(', '));
    for (const sp of out.splay) out.notes.push('Splayed ' + sp.angles.map((d, k) => D(Math.abs(d)) + ' ' + ['front view', 'side view'][k]).filter((_, k) => sp.angles[k]).join(', ') + '; cut from ' + F(sp.section[0]) + ' × ' + F(sp.section[1]) + ' stock ' + F(Math.ceil(sp.stock * 16) / 16) + ' long, ends cut level');
    const degs = [...new Set(out.angles.filter(a => !a.bend).map(a => D(a.deg)))], tapers = [...new Set(out.angles.filter(a => a.bend && !a.splay).map(a => D(a.deg)))];
    if (degs.length) out.notes.push((degs.length > 1 ? 'Angles ' : 'Angle ') + degs.join(', '));
    if (tapers.length) out.notes.push((tapers.length > 1 ? 'Tapers ' : 'Taper ') + tapers.join(', '));
    const TM = out.turnedMarks, tTurn = [...new Set(TM.angles.concat(TM.arcs, TM.curves).map(a => D(Math.abs(a.turn))))].join(', ');
    const tDegs = [...new Set(TM.angles.filter(a => !a.bend).map(a => D(a.deg)))], tTapers = [...new Set(TM.angles.filter(a => a.bend).map(a => D(a.deg)))];
    const tRadii = [...new Set(TM.arcs.filter(a => !a.circle).map(a => 'R ' + F(a.r)))];
    const tBits = [];
    if (tTapers.length) tBits.push((tTapers.length > 1 ? 'tapers ' : 'taper ') + tTapers.join(', '));
    if (tDegs.length) tBits.push((tDegs.length > 1 ? 'angles ' : 'angle ') + tDegs.join(', '));
    if (tRadii.length) tBits.push((tRadii.length > 1 ? 'arcs ' : 'arc ') + tRadii.join(', '));
    if (TM.curves.length) tBits.push('a fair curve');
    if (tBits.length) out.notes.push(tBits.join(', ').replace(/^./, c => c.toUpperCase()) + ' along the part, in its own plane (it runs at ' + tTurn + ' in plan)');
    if (out.curves.length) out.notes.push(out.curves.length === 1 ? 'Fair curve through ' + out.curves[0].pts.length + ' marked points' : out.curves.length + ' fair curves through marked points');
    for (const t of out.turned) {
      out.notes.push('Turned, ⌀' + t.d.map(F).join(' / '));
      const bs = [...new Set(t.beads.map(b => (b.cove ? 'cove' : 'bead') + ' R ' + F(b.r)))];
      if (bs.length) out.notes.push(bs.join(', ').replace(/^./, c => c.toUpperCase()));
    }
    for (const e of out.eased) out.notes.push(F(e.size) + (e.kind === 'roundover' ? ' (R ' + F(e.size) + ') round-over' : ' × 45° chamfer') + ', ' + e.edges.join(' and ') + ' edges');
    out.notes = [...new Set(out.notes)];
    return out;
  }
  const at3 = (axis, q, w) => { const r = [w || 0, w || 0, w || 0], [ua, va] = plAxes(axis); r[ua] = q[0]; r[va] = q[1]; return r; };

  function normalize(plan) {
    const parts = (plan.parts || []).map((p, pi) => {
      const shape = p.shape || [];
      const loc = { adds: [], cuts: [], tenons: [] };
      for (const s of shape) {
        if (s.box) { const a = toAABB(s.box.map(parseLen)); loc.adds.push(a); if (s.role === 'tenon') loc.tenons.push(Object.assign(a, { through: !!s.through })); }
        if (s.cut) loc.cuts.push(Object.assign(toAABB(s.cut.map(parseLen)), s.tool ? { tool: s.tool } : {}));
      }
      // curves, angles and turnings (outline, cutout, lathe, roundover, chamfer), in part coordinates
      loc.shapes = compileShapes(p, loc);
      loc.shapes.key = JSON.stringify(shape);   // what the shaped mesh and lattice caches know it by
      loc.shp = loc.shapes.length ? { list: loc.shapes, inst: { at: [0, 0, 0], rot: 0 } } : null;
      const localSolid = solid(loc.adds, loc.cuts, loc.tenons, loc.shp);
      const instances = (p.instances && p.instances.length ? p.instances : [{ at: [0, 0, 0] }]).map((ins, ii) => {
        const inst = { at: num3(ins.at), rot: ins.rot || 0, mirror: ins.mirror, explode: num3(ins.explode), label: ins.label };
        const adds = loc.adds.map(a => xformAABB(a, inst));
        const cuts = loc.cuts.map(a => xformAABB(a, inst));
        const tenons = loc.tenons.map(a => Object.assign(xformAABB(a, inst), { through: a.through }));
        const shp = loc.shp ? { list: loc.shapes, inst: { at: inst.at, rot: inst.rot, mirror: inst.mirror } } : null;
        const S = solid(adds, cuts, tenons, shp, localSolid);
        return Object.assign(inst, { index: ii, adds, cuts, tenons, shp, solid: S, bbox: S.bbox, key: p.id + '#' + ii });
      });
      return Object.assign({}, p, {
        index: pi,
        t: parseLen(p.t), w: parseLen(p.w), l: parseLen(p.l),
        qty: p.qty == null ? instances.length : p.qty,
        local: loc, localSolid, instances,
        isHardware: p.stock === 'hardware'
      });
    });
    const byId = {};
    for (const p of parts) byId[p.id] = p;
    const mortises = cutMortises(plan, parts, byId);
    return { plan, parts, byId, mortises };
  }

  // world box -> part coordinates of instance I (the inverse of xformAABB)
  function toLocal(a, inst) {
    const xs = [], ys = [];
    for (const cx of [a.min[0], a.max[0]]) for (const cy of [a.min[1], a.max[1]]) {
      const p = rotPt([cx - inst.at[0], cy - inst.at[1], 0], -(inst.rot || 0));
      if (inst.mirror === 'x') p[0] = -p[0];
      if (inst.mirror === 'y') p[1] = -p[1];
      xs.push(p[0]); ys.push(p[1]);
    }
    const r = v => Math.round(v * 1e6) / 1e6;
    return { min: [r(Math.min(...xs)), r(Math.min(...ys)), r(a.min[2] - inst.at[2])], max: [r(Math.max(...xs)), r(Math.max(...ys)), r(a.max[2] - inst.at[2])] };
  }

  // Mortises: a tenon entering a part it is declared joined to is cut out of that part, so every
  // tenon has its mortise, sized to it, in the drawings, the 3D view and the sections. The plan only
  // models the tenon (J.mortiseTenon). Each copy gets its own mortises (corner legs differ); the
  // part's own drawing shows the first copy's. The check still looks at the wood before mortising
  // (I.pre), so a tenon must sit in solid wood of a joined part, and one that enters a part with no
  // joint declared stays an error.
  function cutMortises(plan, parts, byId) {
    const joined = new Set();
    for (const j of plan.joints || []) {
      const ids = (j.parts || []).map(String);
      for (const a of ids) for (const b of ids) if (a !== b) joined.add(a + '~' + b);
    }
    const out = [];
    const withTenons = parts.filter(p => p.local.tenons.length && p.shape && p.shape.length);
    for (const p of parts) {
      if (!p.shape || !p.shape.length || p.isHardware) { for (const I of p.instances) I.pre = I.solid; continue; }
      const body = p.local.adds.filter(a => !p.local.tenons.includes(a));
      for (const I of p.instances) {
        I.pre = I.solid;
        const bodyW = body.map(a => xformAABB(a, I)), mine = [];
        for (const q of withTenons) {
          if (q === p || !joined.has(q.id + '~' + p.id)) continue;
          for (const Q of q.instances) for (const T of Q.tenons) {
            if (!I.bbox || !inter(T, I.bbox)) continue;
            for (const a of bodyW) {
              const x = inter(T, a);
              if (!x || I.cuts.some(c => !c.mortise && x.min.every((v, k) => v >= c.min[k] - EPS && x.max[k] <= c.max[k] + EPS))) continue;
              const m = Object.assign(x, { mortise: true, tenon: q.id, through: !!T.through });
              mine.push(m); out.push({ host: p.id, inst: I.index, guest: q.id, guestInst: Q.index, box: x, tenon: T });
            }
          }
        }
        if (!mine.length) continue;
        I.cuts = I.cuts.concat(mine);
        I.solid = solid(I.adds, I.cuts, I.tenons, I.shp);
        I.bbox = I.solid.bbox;
        if (I.index === 0) {
          p.local.cuts = p.local.cuts.concat(mine.map(m => Object.assign(toLocal(m, I), { mortise: true, tenon: m.tenon, through: m.through })));
          p.localSolid = solid(p.local.adds, p.local.cuts, p.local.tenons, p.local.shp);
        }
      }
    }
    return out;
  }

  // ---------- checks ----------
  // A solid's cells sorted along the axis where they are shortest, so the checks below visit only the
  // cells of B near each cell of A. Curved and reeded parts have thousands of lattice cells; comparing
  // every cell of one part with every cell of the next is what made big shaped plans run for minutes.
  const cellIndexes = new WeakMap();
  function cellIndex(cells) {
    let ix = cellIndexes.get(cells);
    if (ix) return ix;
    let ax = 0, maxLen = Infinity;
    for (let a = 0; a < 3; a++) { let m = 0; for (const c of cells) m = Math.max(m, c.max[a] - c.min[a]); if (m < maxLen) { maxLen = m; ax = a; } }
    const order = cells.map((c, i) => i).sort((i, j) => cells[i].min[ax] - cells[j].min[ax] || i - j);
    const mins = Float64Array.from(order, i => cells[i].min[ax]);
    const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (const c of cells) for (let k = 0; k < 3; k++) { box.min[k] = Math.min(box.min[k], c.min[k]); box.max[k] = Math.max(box.max[k], c.max[k]); }
    ix = { ax, maxLen: cells.length ? maxLen : 0, order, mins, box, cells };
    cellIndexes.set(cells, ix);
    return ix;
  }
  // fn(a, b, j) for each cell a of as (in order) and each cell b of B (j = its index in B.cells) whose
  // boxes, grown by pad, meet. Any pair farther apart has no overlap, contact or gap within pad.
  function eachNear(as, B, pad, fn) {
    const ix = cellIndex(B.cells), { ax, order, mins, box, cells } = ix;
    if (!cells.length) return;
    for (const a of as) {
      if (a.min[0] > box.max[0] + pad || a.max[0] < box.min[0] - pad || a.min[1] > box.max[1] + pad || a.max[1] < box.min[1] - pad || a.min[2] > box.max[2] + pad || a.max[2] < box.min[2] - pad) continue;
      const from = a.min[ax] - pad - ix.maxLen, to = a.max[ax] + pad;
      let lo = 0, hi = mins.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (mins[mid] < from) lo = mid + 1; else hi = mid; }
      for (let i = lo; i < mins.length && mins[i] <= to; i++) {
        const j = order[i], b = cells[j];
        if (b.max[ax] < a.min[ax] - pad) continue;
        let near = true;
        for (let k = 0; k < 3 && near; k++) if (k !== ax && (b.min[k] > a.max[k] + pad || b.max[k] < a.min[k] - pad)) near = false;
        if (near) fn(a, b, j);
      }
    }
  }
  function overlapVol(A, B, onlyTenonA) {
    if (!A.bbox || !B.bbox || !inter(A.bbox, B.bbox)) return 0;
    let v = 0;
    eachNear(A.cells.filter(a => !a.edge && (!onlyTenonA || a.tenon)), B, 0, (a, b) => { if (b.edge) return; const x = inter(a, b); if (x) v += vol(x); });
    return v;
  }
  function overlapTenons(A, B) {
    if (!A.bbox || !B.bbox || !inter(A.bbox, B.bbox)) return 0;
    let v = 0;
    eachNear(A.cells.filter(a => a.tenon && !a.edge), B, 0, (a, b) => { if (!b.tenon || b.edge) return; const x = inter(a, b); if (x) v += vol(x); });
    return v;
  }
  function contactArea(A, B) {
    if (!A.bbox || !B.bbox) return 0;
    for (let i = 0; i < 3; i++) if (A.bbox.min[i] > B.bbox.max[i] + EPS || B.bbox.min[i] > A.bbox.max[i] + EPS) return 0;
    let area = 0;
    eachNear(A.cells, B, 2 * EPS, (a, b) => {
      // a curve or angle passes through one of them: overlap there is the lattice, so it counts as contact
      if (a.edge || b.edge) { const x = inter(a, b); if (x) { const e = [0, 1, 2].map(k => x.max[k] - x.min[k]); area += vol(x) / Math.max(Math.min(...e), 1e-6); return; } }
      for (let ax = 0; ax < 3; ax++) {
        if (Math.abs(a.max[ax] - b.min[ax]) > EPS && Math.abs(b.max[ax] - a.min[ax]) > EPS) continue;
        const o1 = (ax + 1) % 3, o2 = (ax + 2) % 3;
        const d1 = Math.min(a.max[o1], b.max[o1]) - Math.max(a.min[o1], b.min[o1]);
        const d2 = Math.min(a.max[o2], b.max[o2]) - Math.max(a.min[o2], b.min[o2]);
        if (d1 > EPS && d2 > EPS) area += d1 * d2;
      }
    });
    return area;
  }
  function gapBetween(A, B) {
    let d2 = 0;
    for (let i = 0; i < 3; i++) {
      const g = Math.max(0, A.bbox.min[i] - B.bbox.max[i], B.bbox.min[i] - A.bbox.max[i]);
      d2 += g * g;
    }
    return Math.sqrt(d2);
  }
  const fmtBox = a => '[' + a.min.map(v => fmt(v, { unit: false })).join(', ') + '] to [' + a.max.map(v => fmt(v, { unit: false })).join(', ') + ']';
  const AX = ['x', 'y', 'z'];


  // ---- open joints: an end of a part that meets another part should be covered by it ----
  // Is world point q inside solid S (box grid, then any shaping)?
  function inSolid(S, q) {
    if (!S || !S.bbox) return false;
    const b = S.bbox;
    if (q[0] <= b.min[0] || q[0] >= b.max[0] || q[1] <= b.min[1] || q[1] >= b.max[1] || q[2] <= b.min[2] || q[2] >= b.max[2]) return false;
    const base = S.shaped ? S.base : S;
    const find = (g, v) => { let lo = 0, hi = g.length - 1; if (v <= g[0] || v >= g[hi]) return -1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (g[m] <= v) lo = m; else hi = m; } return lo; };
    const i = find(base.xs, q[0]), j = find(base.ys, q[1]), k = find(base.zs, q[2]);
    if (i < 0 || j < 0 || k < 0 || !base.occ(i, j, k)) return false;
    return !(S.shaped && shapedAway(S.shp, q, S.tenons));
  }
  // A solid's flat faces, world coordinates: [{ n, w (n·p on the plane), polys: [[pts]], area }]
  function flatFaces(S) {
    if (S._flat) return S._flat;
    const polys = [];
    if (S.shaped) for (const P of S.mesh.polys) polys.push({ n: P.n, v: P.v });
    else for (const Q of boxSurface(S).quads) { const n = [0, 0, 0]; n[Q.n[0]] = Q.n[1]; polys.push({ n, v: Q.v }); }
    const groups = new Map();
    for (const P of polys) {
      const w = dot3(P.n, P.v[0]), key = P.n.map(x => Math.round(x * 2000)).join() + '|' + Math.round(w * 2000);
      let g = groups.get(key);
      if (!g) { g = { n: P.n, w, polys: [], area: 0 }; groups.set(key, g); }
      g.polys.push(P.v);
      let a = [0, 0, 0];
      for (let i = 1; i < P.v.length - 1; i++) { const c = cross3(sub3(P.v[i], P.v[0]), sub3(P.v[i + 1], P.v[0])); a = a.map((x, k) => x + c[k]); }
      g.area += Math.hypot(...a) / 2;
    }
    return (S._flat = [...groups.values()]);
  }
  // The direction a part runs (its grain, for a stick at any angle): the long axis of its wood, or
  // null when no axis stands out (a square block, a disc).
  function longAxis(S) {
    const cells = S.cells || [];
    let V = 0; const c = [0, 0, 0];
    for (const q of cells) { const v = vol(q); V += v; for (let k = 0; k < 3; k++) c[k] += v * (q.min[k] + q.max[k]) / 2; }
    if (!(V > 0)) return null;
    for (let k = 0; k < 3; k++) c[k] /= V;
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const q of cells) {
      const v = vol(q), m = [0, 1, 2].map(k => (q.min[k] + q.max[k]) / 2 - c[k]), e = [0, 1, 2].map(k => q.max[k] - q.min[k]);
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[a][b] += v * (m[a] * m[b] + (a === b ? e[a] * e[a] / 12 : 0));
    }
    // power iteration for the largest axis, then the next one to see that it stands out
    const top = (A, skip) => { let x = [0.577, 0.581, 0.573]; for (let it = 0; it < 60; it++) { let y = A.map(r => dot3(r, x)); if (skip) { const d = dot3(y, skip); y = y.map((v, k) => v - d * skip[k]); } const l = Math.hypot(...y) || 1; x = y.map(v => v / l); } return { x, l: dot3(A.map(r => dot3(r, x)), x) }; };
    const A1 = top(M), A2 = top(M, A1.x);
    return A1.l > 1.6 * A2.l ? A1.x : null;
  }
  // For each end face of A that meets another part: how much the parts around it cover, how much
  // stands off them across a gap (an open seam), and how much runs past them into the air (an
  // overhang). A face covered only in its middle (a smaller block set on a leg top) is a reveal,
  // not an open joint; a face that looks into A itself (a mortise wall) is not an end at all.
  function openEnds(A, others, opt) {
    const out = [], ax = longAxis(A);
    if (!ax || !A.bbox) return out;
    const d0 = 0.02, maxGap = opt.gap, touch = 1 / 32;
    for (const F of flatFaces(A)) {
      if (F.area < 0.1 || Math.abs(dot3(F.n, ax)) < Math.cos(50 * Math.PI / 180)) continue;
      const n = F.n, t0 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const e1 = norm3(cross3(n, t0)), e2 = cross3(n, e1);
      const o = n.map(x => x * F.w);
      const fb = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
      for (const v of F.polys) for (const q of v) for (let k = 0; k < 3; k++) { fb.min[k] = Math.min(fb.min[k], q[k]); fb.max[k] = Math.max(fb.max[k], q[k]); }
      const near = others.filter(O => O.S.bbox && ![0, 1, 2].some(k => fb.min[k] > O.S.bbox.max[k] + maxGap || fb.max[k] < O.S.bbox.min[k] - maxGap));
      // the face has to touch something (within 1/32") to be at a joint at all
      if (!near.some(O => ![0, 1, 2].some(k => fb.min[k] > O.S.bbox.max[k] + touch || fb.max[k] < O.S.bbox.min[k] - touch))) continue;
      const P2 = F.polys.map(v => v.map(q => [dot3(sub3(q, o), e1), dot3(sub3(q, o), e2)]));
      const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
      for (const v of P2) for (const q of v) for (let k = 0; k < 2; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
      let h = 1 / 16; while ((hi[0] - lo[0]) * (hi[1] - lo[1]) / (h * h) > 2500) h *= 1.5;
      const nu = Math.max(1, Math.ceil((hi[0] - lo[0]) / h)), nv = Math.max(1, Math.ceil((hi[1] - lo[1]) / h));
      const hu = (hi[0] - lo[0]) / nu, hv = (hi[1] - lo[1]) / nv;
      const on = new Int8Array(nu * nv).fill(-1);   // -1 off the face, 0 open air, 1 covered, 2 gap
      const who = new Map();
      let N = 0, cov = 0, gap = 0, air = 0, minGap = Infinity;
      const hit = q => near.find(O => inSolid(O.S, q));
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const q2 = [lo[0] + (i + 0.5) * hu, lo[1] + (j + 0.5) * hv];
        // on the face: wood just behind the plane, none just in front (faster than testing the
        // face's polygons, of which a reeded end has thousands)
        const q = [0, 1, 2].map(k => o[k] + e1[k] * q2[0] + e2[k] * q2[1]);
        const at = t => q.map((x, k) => x + n[k] * t);
        if (!inSolid(A, at(-d0)) || inSolid(A, at(d0))) continue;
        let st = 0, O = hit(at(d0));
        if (O) { st = 1; minGap = 0; }
        else for (let t = 2 * d0; t <= maxGap + 1e-9; t += 1 / 32) {
          if (inSolid(A, at(t))) { st = -2; break; }   // looks back into A: a pocket (mortise, notch)
          O = hit(at(t)); if (O) { st = t < 1 / 16 ? 1 : 2; minGap = Math.min(minGap, t); break; }   // under 1/16": a glue line
        }
        if (st === -2) continue;
        N++;
        on[i * nv + j] = st;
        if (O) who.set(O, (who.get(O) || 0) + 1);
        if (st === 1) cov++; else if (st === 2) gap++; else air++;
      }
      if (!N || (!cov && minGap > touch)) continue;
      const cell = hu * hv;
      let edgeCover = false;
      for (let i = 0; i < nu && !edgeCover; i++) for (let j = 0; j < nv && !edgeCover; j++) {
        if (on[i * nv + j] !== 1) continue;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= nu || b >= nv || on[a * nv + b] < 0) { edgeCover = true; break; } }
      }
      const gapA = gap * cell, airA = air * cell;
      if (cov && !edgeCover) continue;   // a reveal: what it meets sits inside the face
      const seam = gap / N > 0.1 && gapA > 0.1, over = edgeCover && air / N > 0.05 && airA > 0.1;
      if (seam || over) out.push({ n, area: N * cell, covered: cov / N, gapArea: gapA, airArea: airA, seam, over, mate: [...who.entries()].sort((x, y) => y[1] - x[1])[0][0] });
    }
    return out;
  }
  function check(plan) {
    const M = normalize(plan);
    const out = { errors: [], warnings: [], passes: [], contacts: [], stats: {} };
    const said = new Set();
    const once = (list, code, msg, parts) => { if (said.has(code + msg)) return; said.add(code + msg); list.push({ code, msg, parts: parts || [] }); };
    const err = (code, msg, parts) => once(out.errors, code, msg, parts);
    const warn = (code, msg, parts) => once(out.warnings, code, msg, parts);
    const pass = (code, msg) => out.passes.push({ code, msg });
    const cfg = Object.assign({ min_wall: 0.25, tol: 1 / 64 }, (plan.meta && plan.meta.check) || {});
    const name = p => '#' + p.id + ' ' + p.name;

    // ids
    const seen = {};
    for (const p of M.parts) { if (seen[p.id]) err('dup-id', 'Part number ' + p.id + ' is used twice.', [p.id]); seen[p.id] = 1; }

    // 1. quantity and stock dimensions against the modeled geometry
    let dimsOK = 0;
    for (const p of M.parts) {
      if (!p.shape || !p.shape.length) { if (!p.isHardware) warn('no-geometry', name(p) + ' has no geometry, so nothing about its fit can be checked.', [p.id]); continue; }
      if (p.qty !== p.instances.length) err('qty', name(p) + ': cut list says ' + p.qty + ' but the model places ' + p.instances.length + '.', [p.id]);
      if (p.isHardware || p.t == null) continue;
      if (!p.localSolid.bbox) { err('empty', name(p) + ' cuts remove all material.', [p.id]); continue; }
      const sp = p.local.shapes.find(sh => sh.kind === 'splay');
      if (sp) {
        // a splayed leg is cut from its own stick: the section, and at least the length it runs
        const sec = sp.section.slice().sort((a, c) => a - c), tw = [p.t, p.w].sort((a, c) => a - c);
        if (sec.some((v, i) => Math.abs(v - tw[i]) > cfg.tol) || !(p.l >= sp.stock - cfg.tol))
          err('dims', name(p) + ': cut list says ' + [p.t, p.w, p.l].map(v => fmt(v)).join(' x ') + ' but the splayed leg is cut from ' + fmt(sp.section[0]) + ' x ' + fmt(sp.section[1]) + ' stock at least ' + fmt(Math.ceil(sp.stock * 16) / 16) + ' long.', [p.id]);
        else dimsOK++;
        continue;
      }
      const b = p.localSolid.blank || p.localSolid.bbox;   // shaped parts list the blank they are cut from
      const got = [0, 1, 2].map(i => b.max[i] - b.min[i]).sort((a, c) => a - c);
      const want = [p.t, p.w, p.l].sort((a, c) => a - c);
      const bad = got.some((g, i) => Math.abs(g - want[i]) > cfg.tol);
      if (bad) err('dims', name(p) + ': cut list says ' + [p.t, p.w, p.l].map(v => fmt(v)).join(' x ') + ' but the model measures ' + got.map(v => fmt(v)).join(' x ') + ' (sorted). One of them is wrong.', [p.id]);
      else dimsOK++;
    }
    pass('dims', dimsOK + ' parts: cut list T x W x L matches the modeled geometry.');

    // 2. thin walls left by cuts (slots, notches)
    for (const p of M.parts) {
      if (p.isHardware) continue;
      const min = p.min_wall != null ? parseLen(p.min_wall) : cfg.min_wall;
      for (const a of p.local.adds) for (const c of p.local.cuts) {
        if (c.mortise || !inter(a, c)) continue;
        for (let ax = 0; ax < 3; ax++) {
          const lo = c.min[ax] - a.min[ax], hi = a.max[ax] - c.max[ax];
          for (const w of [lo, hi]) if (w > EPS && w < min - EPS) warn('thin-wall', name(p) + ': a cut leaves a ' + fmt(w) + ' wall along ' + AX[ax] + ' (minimum ' + fmt(min) + ').', [p.id]);
        }
      }
    }

    // joint lookup
    const joints = (plan.joints || []).map((j, i) => Object.assign({ id: j.id || 'J' + (i + 1) }, j, { parts: (j.parts || []).map(String) }));
    const jointFor = (a, b) => joints.filter(j => j.parts.includes(a) && j.parts.includes(b));
    for (const j of joints) for (const id of j.parts) if (!M.byId[id]) err('joint-ref', 'Joint ' + j.id + ' names part ' + id + ', which does not exist.');

    // 3. interference, tenon seating, contacts
    const inst = [];
    for (const p of M.parts) if (p.shape && p.shape.length) for (const i of p.instances) inst.push({ p, i });
    const pairContact = {};
    const tenonSeated = new Map();
    let interf = 0;
    for (let x = 0; x < inst.length; x++) for (let y = x + 1; y < inst.length; y++) {
      const A = inst[x], B = inst[y];
      const SA = A.i.pre, SB = B.i.pre;
      if (!SA.bbox || !SB.bbox) continue;
      const ov = overlapVol(SA, SB);
      if (ov > 1e-5) {
        const tA = overlapVol(SA, SB, true), tB = overlapVol(SB, SA, true);
        const declared = A.p.id === B.p.id ? [] : jointFor(A.p.id, B.p.id);
        if ((tA + tB) > 1e-5 && !declared.length) err('tenon-undeclared', 'A tenon of ' + name(tA ? A.p : B.p) + ' enters ' + name(tA ? B.p : A.p) + ' but no joint between them is declared.', [A.p.id, B.p.id]);
        const tt = overlapTenons(SA, SB);
        if (tt > 1e-5) err('tenon-clash', 'Tenons of ' + name(A.p) + ' (' + (A.i.index + 1) + ') and ' + name(B.p) + ' (' + (B.i.index + 1) + ') run into each other inside the part they share (' + tt.toFixed(3) + ' cu in). Shorten them or move one so each has its own mortise.', [A.p.id, B.p.id]);
        const resid = ov - tA - tB;
        if (resid > 1e-4) {
          interf++;
          const where = (() => { for (const a of SA.cells) { if (a.tenon || a.edge) continue; let first = -1, z = null; eachNear([a], SB, 0, (a2, b, j) => { if (b.tenon || b.edge || (first >= 0 && j > first)) return; const x = inter(a, b); if (x) { first = j; z = x; } }); if (z) return fmtBox(z); } return ''; })();
          err('interference', name(A.p) + ' (' + (A.i.index + 1) + ') and ' + name(B.p) + ' (' + (B.i.index + 1) + ') occupy the same ' + resid.toFixed(3) + ' cu in near ' + where + '. Two pieces of wood cannot be in one place: add a notch, a cut, or move one.', [A.p.id, B.p.id]);
        }
        // record tenon volume seated in other parts
        for (const [S, P, I, O] of [[SA, A.p, A.i, SB], [SB, B.p, B.i, SA]]) {
          for (let ti = 0; ti < I.tenons.length; ti++) {
            const T = I.tenons[ti];
            let v = 0; eachNear(S.cells.filter(c => c.tenon && inside(c.min.map((m, k) => (m + c.max[k]) / 2), T)), O, 0, (c, o) => { const z = inter(c, o); if (z) v += vol(z); });
            const k = I.key + '/' + ti; tenonSeated.set(k, (tenonSeated.get(k) || 0) + v);
            // mortise walls around the tenon in the mating part
            if (v > 0) for (const ob of (O === SB ? B.i : A.i).adds) {
              if (!inter(ob, T)) continue;
              for (let ax = 0; ax < 3; ax++) for (const w of [T.min[ax] - ob.min[ax], ob.max[ax] - T.max[ax]]) {
                if (w > EPS && w < 3 / 16 - EPS) warn('mortise-wall', 'The mortise for ' + name(P) + ' leaves a ' + fmt(w) + ' wall in ' + name(O === SB ? B.p : A.p) + ' along ' + AX[ax] + '.', [P.id]);
              }
            }
          }
        }
      }
      const area = contactArea(SA, SB);
      if (area > 1e-4 && A.p.id !== B.p.id) {
        const k = [A.p.id, B.p.id].sort().join('~');
        pairContact[k] = (pairContact[k] || 0) + area;
      }
    }
    if (!interf) pass('interference', 'No two parts occupy the same space (tenons excepted, inside declared joints).');

    // tenons fully seated
    for (const p of M.parts) for (const I of p.instances) I.tenons.forEach((T, ti) => {
      const S = I.pre;
      let tv = 0; for (const c of S.cells) if (c.tenon && inside(c.min.map((m, k) => (m + c.max[k]) / 2), T)) tv += vol(c);
      const seated = tenonSeated.get(I.key + '/' + ti) || 0;
      if (!T.through && seated < tv - 1e-4) err('tenon-seat', name(p) + ' (' + (I.index + 1) + '): ' + (tv - seated).toFixed(3) + ' of ' + tv.toFixed(3) + ' cu in of a tenon is outside any mating part. Either the tenon is too long, the mortise is in the wrong place, or the part is not where it should be.', [p.id]);
    });

    // 4. declared joints must touch (or bridge a declared hardware gap)
    const adj = {};
    const link = (a, b) => { (adj[a] = adj[a] || new Set()).add(b); (adj[b] = adj[b] || new Set()).add(a); };
    for (const k in pairContact) { const [a, b] = k.split('~'); link(a, b); out.contacts.push({ a, b, area: pairContact[k] }); }
    let jointsOK = 0;
    for (const j of joints) {
      const ps = j.parts.filter(id => M.byId[id] && M.byId[id].shape && M.byId[id].shape.length);
      if (j.gap != null) {
        const max = parseLen(j.gap);
        for (let a = 0; a < ps.length; a++) for (let b = a + 1; b < ps.length; b++) {
          let best = Infinity;
          for (const ia of M.byId[ps[a]].instances) for (const ib of M.byId[ps[b]].instances) best = Math.min(best, gapBetween(ia.solid, ib.solid));
          if (best > max + cfg.tol) err('joint-gap', 'Joint ' + j.id + ' (' + j.type + '): #' + ps[a] + ' and #' + ps[b] + ' are ' + fmt(best) + ' apart; the hardware bridges at most ' + fmt(max) + '.', [ps[a], ps[b]]);
          else link(ps[a], ps[b]);
        }
        jointsOK++;
        continue;
      }
      let ok = true;
      for (const id of ps) {
        const touches = ps.some(o => o !== id && pairContact[[id, o].sort().join('~')]);
        if (!touches && ps.length > 1) { ok = false; err('joint-no-contact', 'Joint ' + j.id + ' (' + j.type + ') says #' + id + ' ' + M.byId[id].name + ' joins ' + ps.filter(o => o !== id).map(o => '#' + o).join(', ') + ', but it touches none of them in the model.', [id]); }
      }
      if (ok) jointsOK++;
    }
    pass('joints', jointsOK + ' of ' + joints.length + ' declared joints have real contact (or a hardware gap within tolerance).');

    // 5. contacts nobody declared
    for (const c of out.contacts) {
      if (!jointFor(c.a, c.b).length) warn('undeclared-contact', '#' + c.a + ' ' + M.byId[c.a].name + ' touches #' + c.b + ' ' + M.byId[c.b].name + ' (' + c.area.toFixed(2) + ' sq in) but no joint says how they are held together.', [c.a, c.b]);
    }

    // 5b. open joints: where the end of a part meets other parts, they should cover the end. An end
    // that stands off its mate across a gap, or runs past it into the air, leaves an open face at the
    // joint (a bracket set on a leg's corner, a 2-1/4" rail on a 1-1/2" block).
    {
      const all = [], done = new Set();
      for (const p of M.parts) if (p.shape && p.shape.length && !p.isHardware) for (const I of p.instances) if (I.solid && I.solid.bbox) all.push({ p, S: I.solid });
      const touching = new Set(out.contacts.flatMap(c => [c.a, c.b]));
      for (const X of all) {
        if (!touching.has(X.p.id) || X.p.stock === 'sheet') continue;   // a panel's edges sit in rabbets and dados
        // square, box-built ends are left to the contact checks: this is for parts cut to an angle or
        // a shape (45° brackets, splayed legs, tapered rails), where an end can be left open
        if (!X.p.local.shapes.some(sh => sh.kind === 'outline' || sh.kind === 'cutout' || sh.kind === 'splay')) continue;
        const others = all.filter(O => O !== X && gapBetween(O.S, X.S) <= 1);
        for (const f of openEnds(X.S, others, { gap: 1 })) {
          const pa = X.p, pb = f.mate.p, k = pa.id + '>' + pb.id;

          if (done.has(k)) continue; done.add(k);
          const pct = Math.round(f.covered * 100);
          err('open-joint', 'The end of ' + name(pa) + ' meets ' + name(pb) + ' but ' + (f.seam
            ? 'stands off it across an open gap over ' + f.gapArea.toFixed(2) + ' sq in of the end (' + pct + '% of the end touches). Cut the end to lie flat on the face of ' + name(pb) + ' (match its angle or slope), or turn one part so a flat face meets the other.'
            : 'runs past it: ' + f.airArea.toFixed(2) + ' sq in of the end hangs in the air (' + pct + '% is covered). Size or taper ' + name(pa) + ' so its end fits inside the face of ' + name(pb) + ', or make ' + name(pb) + ' big enough to cover it.'), [pa.id, pb.id]);
        }
      }
      if (!done.size) pass('open-joint', 'Every end that meets another part is covered where it meets (no open gaps or overhangs at the joints).');
    }

    // 6. everything connects into one assembly
    const ids = M.parts.filter(p => p.shape && p.shape.length).map(p => p.id);
    const comp = []; const seenC = new Set();
    for (const id of ids) {
      if (seenC.has(id)) continue;
      const stack = [id], group = []; seenC.add(id);
      while (stack.length) { const c = stack.pop(); group.push(c); for (const n of (adj[c] || [])) if (!seenC.has(n)) { seenC.add(n); stack.push(n); } }
      comp.push(group);
    }
    if (comp.length > 1) {
      comp.sort((a, b) => b.length - a.length);
      for (const g of comp.slice(1)) err('floating', 'Not connected to the main assembly: ' + g.map(id => '#' + id + ' ' + M.byId[id].name).join(', ') + '.', g);
    } else if (ids.length) pass('connected', 'All ' + ids.length + ' modeled parts connect into one assembly.');

    // 6b. every shaped part is a closed solid (STL, SketchUp and Hew exports need it; a leak is an
    // engine bug, not a design mistake, so it warns instead of blocking the plan)
    let sealedN = 0;
    for (const p of M.parts) {
      if (p.isHardware || !p.instances.some(I => I.solid && I.solid.shaped)) continue;
      const bad = p.instances.filter(I => I.solid && I.solid.shaped && openEdges(I.solid) > 0);
      if (bad.length) warn('part-leaks', name(p) + ': the 3D surface of ' + bad.length + ' of ' + p.instances.length + ' copies has open edges, so exports to SketchUp, Hew or STL will not see a closed solid.', [p.id]);
      else sealedN++;
    }
    if (sealedN) pass('sealed', sealedN + ' shaped parts have closed, watertight surfaces.');

    // 7. parts with no joint at all
    for (const p of M.parts) if (!p.isHardware && p.shape && p.shape.length && !joints.some(j => j.parts.includes(p.id))) warn('no-joint', name(p) + ' is not part of any declared joint.', [p.id]);

    // 8. joint rules of thumb
    let tenonsRead = 0;
    for (const j of joints) {
      if (j.type === 'mortise-tenon' || j.type === 'stub-tenon') {
        for (const id of j.parts) {
          const p = M.byId[id]; if (!p || !p.local.tenons.length || !p.t) continue;
          for (const T of p.local.tenons) {
            const d = [0, 1, 2].map(i => T.max[i] - T.min[i]).sort((a, b) => a - b);
            const r = d[0] / p.t;
            tenonsRead++;
            if (r < 0.25 || r > 0.55) warn('tenon-ratio', name(p) + ': tenon is ' + fmt(d[0]) + ' thick on ' + fmt(p.t) + ' stock (' + Math.round(r * 100) + '%). Aim for about a third to a half.', [id]);
          }
        }
      }
      if (j.type === 'castle') {
        for (const id of j.parts) {
          const p = M.byId[id]; const cuts = p ? p.local.cuts.filter(c => !c.mortise) : []; if (cuts.length < 2) continue;
          const b = p.localSolid.bbox, wmin = Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1]);
          for (const a of p.local.adds) for (const c of cuts) for (let ax = 0; ax < 2; ax++) {
            for (const w of [c.min[ax] - a.min[ax], a.max[ax] - c.max[ax]]) if (w > EPS && w < wmin / 4 - EPS) warn('castle-tower', name(p) + ': castle towers are ' + fmt(w) + ' on a ' + fmt(wmin) + ' post. Below a quarter of the post they snap off when a rail is dropped in.', [id]);
          }
        }
      }
    }

    // 8b. every joint has its mating half: a tenon joint has a tenon in a mortise, a housed joint a
    // cut in one part that another part of the joint fills, a dowel joint its bores
    const TENON = /tenon/, HOUSED = /^(dado|groove|rabbet|housed|housing|bridle|castle|half-lap|lap|notch|slot)$/;
    let paired = 0, pairedOf = 0;
    for (const j of joints) {
      const ps = j.parts.filter(id => M.byId[id] && M.byId[id].shape && M.byId[id].shape.length);
      if (ps.length < 2) continue;
      if (TENON.test(j.type)) {
        pairedOf++;
        if (M.mortises.some(m => ps.includes(m.host) && ps.includes(m.guest))) paired++;
        else err('joint-no-mortise', 'Joint ' + j.id + ' (' + j.type + ') joins ' + ps.map(id => '#' + id).join(', ') + ', but no tenon of one enters another, so there is no mortise to cut and the parts only butt together. Model the tenons with J.mortiseTenon, or call the joint what it is.', ps);
      } else if (HOUSED.test(j.type)) {
        pairedOf++;
        let found = false;
        for (const a of ps) for (const b of ps) {
          if (found || a === b) continue;
          for (const IA of M.byId[a].instances) for (const IB of M.byId[b].instances) {
            if (found) break;
            for (const c of IA.cuts) {
              if (c.mortise || !inter(c, IB.pre.bbox || c)) continue;
              if (IB.pre.cells.some(cell => inter(cell, c))) { found = true; break; }
            }
          }
        }
        if (found) paired++;
        else err('joint-no-housing', 'Joint ' + j.id + ' (' + j.type + ') joins ' + ps.map(id => '#' + id).join(', ') + ', but no part in it is cut to take another: the ' + j.type + ' is missing from the model. Cut it with the J helper (J.' + (j.type === 'half-lap' ? 'halfLap' : j.type) + ') or call the joint what it is.', ps);
      } else if (/dowel/.test(j.type)) {
        pairedOf++;
        if ((plan.bores || []).some(b => b.joint === j.id)) paired++;
        else warn('joint-no-bore', 'Joint ' + j.id + ' (' + j.type + ') has no bores in plan.bores, so the dowel holes in ' + ps.map(id => '#' + id).join(' and ') + ' are not drawn or checked to line up. Add a bore with joint: \'' + j.id + '\' through both parts.', ps);
      }
    }
    if (pairedOf && paired === pairedOf) pass('joint-pairs', paired + ' of ' + pairedOf + ' tenon, housed and dowel joints have both halves modeled: ' + M.mortises.length + ' mortises cut to their tenons, slots and dados filled by their mating part.');

    if (tenonsRead && !out.warnings.some(w => w.code === 'tenon-ratio' || w.code === 'mortise-wall' || w.code === 'thin-wall'))
      pass('joint-rules', tenonsRead + ' tenon' + (tenonsRead > 1 ? 's are' : ' is') + ' a third to a half of ' + (tenonsRead > 1 ? 'their' : 'its') + ' stock, and every mortise and cut leaves at least the minimum wall.');

    // 9. cross-grain glue on wide solid parts
    for (const j of joints) {
      if (!j.glue) continue;
      const ps = j.parts.map(id => M.byId[id]).filter(Boolean);
      for (const p of ps) {
        if (p.stock !== 'solid' || !p.w || p.w < 6 || !p.instances.length) continue;
        const wAxis = localAxisOf(p, p.w), I = p.instances[0];
        if (wAxis < 0) continue;
        const wWorld = axisAfterRot(wAxis, I.rot);
        for (const q of ps) {
          if (q === p || q.stock !== 'solid' || !q.instances.length) continue;
          const lAxis = localAxisOf(q, q.l); if (lAxis < 0) continue;
          if (axisAfterRot(lAxis, q.instances[0].rot) === wWorld) warn('cross-grain', 'Joint ' + j.id + ' glues ' + name(q) + ' long grain across the ' + fmt(p.w) + ' width of ' + name(p) + '. Seasonal movement will split one of them; use a sliding joint, slotted screws, or glue only the middle.', [p.id, q.id]);
        }
      }
    }

    // 10. cut depth against the tool named for it (shape cut `tool`)
    const tools = Object.assign({}, TOOLS, (plan.meta && plan.meta.tools) || {});
    let toolCuts = 0;
    for (const p of M.parts) for (const c of p.local.cuts) {
      if (!c.tool) continue;
      toolCuts++;
      const reach = tools[c.tool];
      if (reach == null) { warn('tool-unknown', name(p) + ': a cut names tool "' + c.tool + '", which has no depth limit. Add it to meta.tools as { "' + c.tool + '": depth }.', [p.id]); continue; }
      const d = cutDepth(p, c);
      if (d != null && d > parseLen(reach) + EPS) warn('tool-depth', name(p) + ': a ' + fmt(d) + ' deep cut is listed for the ' + c.tool + ', which reaches ' + fmt(parseLen(reach)) + '. Name a tool that can make it (bandsaw and chisel, router in passes) or make the cut shallower.', [p.id]);
    }

    if (toolCuts && !out.warnings.some(w => w.code === 'tool-depth' || w.code === 'tool-unknown'))
      pass('tool-reach', toolCuts + ' cut' + (toolCuts > 1 ? 's are' : ' is') + ' within the depth of the tool named for ' + (toolCuts > 1 ? 'them' : 'it') + '.');

    // 11. bores and fasteners (plan.bores)
    boreChecks(M, plan, cfg, err, warn, pass);

    // 11b. drawers (plan.drawers): box, slide and front against the slide maker's numbers
    out.stats.drawers = drawerChecks(M, plan, err, warn, pass);

    // 11c. doors (plan.doors): leaves and hinges against the hinge maker's overlay and reveal tables
    out.stats.doors = doorChecks(M, plan, err, warn, pass);

    // 12. overall size
    const world = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (const { i } of inst) if (i.bbox) for (let a = 0; a < 3; a++) { world.min[a] = Math.min(world.min[a], i.bbox.min[a]); world.max[a] = Math.max(world.max[a], i.bbox.max[a]); }
    const size = [0, 1, 2].map(a => world.max[a] - world.min[a]);
    out.stats.overall = size; out.stats.world = world;
    const ov = plan.meta && plan.meta.overall;
    if (ov && inst.length) {
      const want = [ov.w, ov.d, ov.h].map(parseLen);
      const labels = ['width', 'depth', 'height'];
      let ok = true;
      want.forEach((v, a) => { if (v != null && Math.abs(v - size[a]) > cfg.tol * 2) { ok = false; err('overall', 'Title block says overall ' + labels[a] + ' ' + fmt(v) + ' but the model measures ' + fmt(size[a]) + '.'); } });
      if (ok) pass('overall', 'Overall size in the title block matches the model: ' + size.map(v => fmt(v)).join(' W x ') .replace(/ W x ([^ ]+)$/, ' D x $1') + ' H.');
    }

    // 13. lumber stats
    out.stats.lumber = lumberStats(M);
    // 14. lumber yield: a rough-stock group whose parts use little of the wood drawn for them. The
    // layout already nests parts and plans thin parts from thicker stock where that helps, so a low
    // yield usually means an odd thickness or one long part; a warning, since figure or grain match
    // can justify it.
    for (const g of layouts(M, plan)) {
      if (g.kind !== 'board' || g.sold !== 'bf' || !g.bf) continue;
      const ids = [...new Set(g.pieces.map(p => p.id))];
      if (g.yield < 0.35 && g.bf - g.net >= 2) warn('lumber-yield', quarterName(g.t) + ' ' + g.material + ': the parts use ' + Math.round(g.yield * 100) + '% of the ' + g.bf.toFixed(1) + ' bd ft drawn for them. Use a standard thickness (3/4 or 1/2 from 4/4, 1-3/4 from 8/4), or move these parts to stock already on the list, unless figure or grain match needs it.', ids);
    }
    // 15. paperwork: hand-written dimension labels, and sizes in the steps, against the model
    paperworkChecks(M, plan, cfg, err, warn, pass);
    // 16. shop error: the plan built 200 times with ordinary saw and planer error; fits that bind
    const joined = jointSet(plan), faces = shopFaces(M, joined, SHOP.max_gap);
    shopErrorChecks(M, plan, cfg, warn, pass, out, faces);
    // 17. strength and stability: shelf sag, tip-over (an error), wood movement
    sagChecks(M, plan, cfg, warn, pass, joined);
    loadPathChecks(M, plan, warn, pass);
    tipChecks(M, plan, cfg, err, warn, pass);
    movementChecks(M, plan, cfg, warn, pass, faces);
    // 18. drawer paths: each drawer opens all the way on its slides
    pathChecks(M, plan, err, pass);
    // 19. movers: every door and drawer is declared, so the checks above can open it, and has a pull
    moverChecks(M, plan, err, warn, pass);
    // 20. door sweep: each door swings open clear of every other part
    sweepChecks(M, plan, warn, pass);
    out.model = M;
    return out;
  }
  // ---- Paperwork: the drawings and the words say what the model says ----
  // A length written in text: 1-1/2", 3/4", 26-1/2", 1.25", 1 1/2 in, 12 mm.
  const TEXT_LEN = /(?:^|[^\d\/.])((?:\d+(?:\.\d+)?(?:[ -]\d+\/\d+)?)|(?:\d+\/\d+))\s*(?:["”″]|in\b|inch(?:es)?\b|-inch\b|(mm)\b)/g;
  function textLengths(text) {
    const out = [];
    for (const m of String(text || '').matchAll(TEXT_LEN)) {
      let v; try { v = parseLen(m[1].replace(' ', '-')); } catch (e) { continue; }
      if (m[2]) v /= 25.4;
      if (v != null && v > 0) out.push({ v, raw: m[0].replace(/^[^\d]/, '').trim(), at: m.index });
    }
    return out;
  }
  // What a hand-written dimension label claims: a length, or a range ('1/2" to 17/32"'). null when
  // the label is not a plain length (R 2", 3 @ 4", 2x, typ. counts, ±): those are read by people only.
  function labelClaim(text) {
    const t = String(text).trim();
    if (!t || /^[RØ⌀]|±|@|×|\bx\b|%|°/i.test(t)) return null;
    const one = '(\\d+(?:\\.\\d+)?(?:[ -]\\d+\\/\\d+)?|\\d+\\/\\d+)\\s*(?:["”″]|in\\b|(mm)\\b)?';
    const len = (n, mm) => { try { const v = parseLen(n.replace(' ', '-')); return v == null ? null : mm ? v / 25.4 : v; } catch (e) { return null; } };
    let m = new RegExp('^' + one + '(?:\\s*(?:to|–|—)\\s*|\\s+-\\s+)' + one + '(?:\\s+[a-z. ]*)?$', 'i').exec(t);
    if (m) { const a = len(m[1], m[2]), b = len(m[3], m[4]); return a != null && b != null ? { lo: Math.min(a, b), hi: Math.max(a, b) } : null; }
    m = new RegExp('^' + one + '(?:\\s+[a-z. ,]*)?$', 'i').exec(t);
    if (m) { const v = len(m[1], m[2]); return v != null ? { lo: v, hi: v } : null; }
    return null;
  }
  function paperworkChecks(M, plan, cfg, err, warn, pass) {
    const tol = Math.max(cfg.tol * 2, 1 / 32);
    // 1. dimension labels a person typed: on elevations and sections (view.dims), details and jigs.
    // Unlabelled dimensions print the distance they span, so only typed labels can be wrong.
    const dims = [];
    const vd = (plan.view && plan.view.dims) || {};
    for (const key of Object.keys(vd)) (vd[key] || []).forEach((d, i) => { if (d && d.text != null && d.a && d.b) dims.push({ where: 'view.dims.' + key + '[' + i + ']', name: (key.length === 1 ? 'Section ' + key + '–' + key : key[0].toUpperCase() + key.slice(1) + ' elevation'), a: d.a.map(parseLen), b: d.b.map(parseLen), text: d.text }); });
    const items = (list, kind) => (list || []).forEach((d, di) => (d.items || []).forEach((it, ii) => { if (it && it.dim && it.text != null) { const n = it.dim.map(parseLen); dims.push({ where: kind + '[' + di + '].items[' + ii + ']', name: (kind === 'jigs' ? 'Shop aid' : 'Detail') + ' "' + (d.title || di + 1) + '"', a: [n[0], n[1]], b: [n[2], n[3]], text: it.text }); } }));
    items(plan.details, 'details'); items(plan.jigs, 'jigs');
    let labelled = 0;
    for (const d of dims) {
      const c = labelClaim(d.text); if (!c) continue;
      const span = Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1]);
      if (span < c.lo - tol || span > c.hi + tol) err('dim-label', d.name + ': the dimension labelled "' + d.text + '" spans ' + fmt(span) + ' as drawn (' + d.where + '). Fix the label or move its ends to the edges it measures.');
      else labelled++;
    }
    if (labelled) pass('dim-labels', labelled + ' hand-labelled dimensions match the distance they span.');

    // 2. sizes in the steps and part notes, against the parts each sentence names. A size within 1/8"
    // of one of those parts' sizes but matching nothing in the plan is probably left over from an
    // earlier revision ("a 3/4\" dado" for a shelf now 13/16" thick).
    const known = [];
    // positions and drawing coordinates match almost any size; part and cut sizes are added below
    const SKIP = new Set(['instances', 'at', 'box', 'shape', 'explode', 'view', 'details', 'jigs', 'story_sticks', 'materials', 'review', 'revisions', 'copies', 'parts', 'steps', 'callout']);
    const addN = v => { if (typeof v === 'number' && isFinite(v) && v > 0) known.push(v); };
    (function walk(o, k) {
      if (typeof o === 'number') addN(o);
      else if (typeof o === 'string') { if (!/^(text|title|note|wrong|intro|purpose|use|why|what|item|name|sub|hint|cutting_note|details_intro|hardware_note)$/.test(k) && /^[\d\s\-\/.]+["”″]?$/.test(o.trim())) { try { addN(parseLen(o)); } catch (e) {} } }
      else if (Array.isArray(o)) o.forEach(x => walk(x, k));
      else if (o && typeof o === 'object') for (const kk of Object.keys(o)) { if (!SKIP.has(kk)) walk(o[kk], kk); }
    })(plan, '');
    const sizesOf = p => {
      const out = [p.t, p.w, p.l].filter(v => v != null);
      for (const c of [...(p.local.cuts || []), ...(p.local.tenons || [])]) for (let a = 0; a < 3; a++) out.push(c.max[a] - c.min[a]);
      return out.filter(v => v > 0);
    };
    for (const p of M.parts) for (const v of sizesOf(p)) known.push(v);
    const matches = (v, list) => list.some(m => Math.abs(m - v) <= 1 / 64 + 1e-9);
    const texts = [];
    (plan.steps || []).forEach((st, i) => { texts.push({ where: 'Step ' + (i + 1) + (st.title ? ' "' + st.title + '"' : ''), text: st.text }); if (st.wrong) texts.push({ where: 'Step ' + (i + 1) + ' "Don\'t" panel', text: typeof st.wrong === 'string' ? st.wrong : st.wrong.text }); });
    for (const p of plan.parts || []) if (p.note) texts.push({ where: 'cut list note for #' + p.id, text: p.note, self: String(p.id) });
    let read = 0;
    for (const T of texts) {
      for (const sentence of String(T.text || '').split(/(?<=[.;!?])\s+/)) {
        const ids = [...new Set([...sentence.matchAll(/\{#([^}]+)\}/g)].map(m => m[1]).concat(T.self ? [T.self] : []))].filter(id => M.byId[id] && !M.byId[id].isHardware);
        if (!ids.length) continue;
        const own = ids.flatMap(id => sizesOf(M.byId[id]));
        for (const L of textLengths(sentence)) {
          read++;
          if (matches(L.v, own) || matches(L.v, known)) continue;
          const near = own.filter(m => Math.abs(m - L.v) <= 0.125 + 1e-9).sort((a, b) => Math.abs(a - L.v) - Math.abs(b - L.v))[0];
          if (near != null) warn('text-size', T.where + ' says ' + L.raw + ' where ' + ids.map(id => '#' + id + ' ' + M.byId[id].name).join(', ') + ' measures ' + fmt(near) + ' in the model, and nothing in the plan is ' + L.raw + '. Update the text, or say why it differs.', ids);
        }
      }
    }
    if (read) pass('text-sizes', read + ' sizes in the steps and part notes read against the parts they name.');
  }
  // ---- Shop error: build the plan many times with the small errors a careful shop makes ----
  // Every cut is off a little (saw and stop setups: +-1/32" on width and length; planer and plywood
  // thickness: +-1/64"; each a 2-sigma bound). Parts that are glued, screwed or seated against each
  // other are placed off the faces they meet, so errors carry along the assembly the way they do on
  // the bench. Three things can go wrong:
  //   clearance  a designed gap of 1/4" or less between parts no joint holds (a drawer box in its
  //              opening, a panel in a groove) closes, and the part binds;
  //   float      a piece nothing holds along an axis no longer fits between its neighbours;
  //   loop       two faces that meet are reached by two chains of parts, and the chains disagree
  //              by more than 1/16" (a shelf that has to fit a case already glued up).
  // Seeded, so the same plan always gives the same answer.
  const SHOP = { trials: 200, saw: 1 / 32, thickness: 1 / 64, max_gap: 0.25, loop: 1 / 16, clearance_rate: 0.05, loop_rate: 0.10 };
  function shopFaces(M, joined, maxGap) {
    const inst = [];
    for (const p of M.parts) if (p.shape && p.shape.length) for (const I of p.instances) if (I.pre && I.pre.bbox) inst.push({ p, I, key: I.key });
    const links = [], gaps = [];
    const near = (a, b, d) => [0, 1, 2].every(k => a.min[k] <= b.max[k] + d && b.min[k] <= a.max[k] + d);
    for (let x = 0; x < inst.length; x++) for (let y = x + 1; y < inst.length; y++) {
      const A = inst[x], B = inst[y], ba = A.I.pre.bbox, bb = B.I.pre.bbox;
      if (!near(ba, bb, maxGap)) continue;
      const held = joined.has(A.p.id + '~' + B.p.id), seen = new Set();
      const add = (list, f) => { const k = f.ax + ':' + f.a.key + ':' + f.ca.toFixed(4) + ':' + f.cb.toFixed(4); if (!seen.has(k)) { seen.add(k); list.push(f); } };
      const bCells = B.I.pre.cells;
      for (const a of A.I.pre.cells) { if (a.edge) continue; const js = []; eachNear([a], B.I.pre, maxGap, (a2, b, j) => js.push(j)); js.sort((i, j) => i - j); for (const j of js) { const b = bCells[j]; if (b.edge || !near(a, b, maxGap)) continue;
        for (let ax = 0; ax < 3; ax++) {
          const o1 = (ax + 1) % 3, o2 = (ax + 2) % 3;
          const d1 = Math.min(a.max[o1], b.max[o1]) - Math.max(a.min[o1], b.min[o1]);
          const d2 = Math.min(a.max[o2], b.max[o2]) - Math.max(a.min[o2], b.min[o2]);
          if (d1 <= 1e-3 || d2 <= 1e-3) continue;
          for (const [lo, hi, L, H] of [[a, b, A, B], [b, a, B, A]]) {
            const g = hi.min[ax] - lo.max[ax];
            if (g < -EPS || g > maxGap) continue;
            // touching faces, and gaps a joint holds (slides, spacers, hardware), place the parts;
            // any other gap is clearance
            const f = { ax, a: L, b: H, ca: lo.max[ax], cb: hi.min[ax], g: Math.max(g, 0), area: d1 * d2 };
            if (g <= 1e-4) add(links, f); else if (held) add(links, Object.assign(f, { area: 0 })); else add(gaps, f);
          }
        }
      } }
      // jointed parts lined up flush (a butt-joined side flush with the bottom's end) are placed by it
      if (held) for (let ax = 0; ax < 3; ax++) for (const end of ['min', 'max']) {
        if (Math.abs(ba[end][ax] - bb[end][ax]) > 1e-4) continue;
        const o = [0, 1, 2].filter(k => k !== ax);
        if (o.some(k => Math.min(ba.max[k], bb.max[k]) - Math.max(ba.min[k], bb.min[k]) < -1e-4)) continue;
        add(links, { ax, a: A, b: B, ca: ba[end][ax], cb: bb[end][ax], g: 0, area: -1, flush: true });
      }
    }
    return { inst, links, gaps };
  }
  function shopSweep(M, plan, opts) {
    const o = Object.assign({}, SHOP, opts || {});
    const joined = new Set();
    for (const j of plan.joints || []) { const ids = (j.parts || []).map(String); for (const a of ids) for (const b of ids) if (a !== b) joined.add(a + '~' + b); }
    const F = o.faces || shopFaces(M, joined, o.max_gap), inst = F.inst, byKey = new Map(inst.map(n => [n.key, n]));
    for (const n of inst) {
      const b = n.I.pre.bbox;
      n.min = b.min; n.ext = [0, 1, 2].map(k => b.max[k] - b.min[k]);
      n.tol = n.ext.map(e => n.p.isHardware ? 0 : (n.p.t != null && Math.abs(e - n.p.t) < 1e-3 ? o.thickness : o.saw));
    }
    // per axis: a spanning tree over the links, biggest glue faces first; the links left over close loops
    const axes = [0, 1, 2].map(ax => {
      const parent = new Map(inst.map(n => [n.key, n.key]));
      const find = k => { while (parent.get(k) !== k) { parent.set(k, parent.get(parent.get(k))); k = parent.get(k); } return k; };
      const tree = [], loops = [];
      for (const e of F.links.filter(l => l.ax === ax).sort((p, q) => q.area - p.area)) {
        const ra = find(e.a.key), rb = find(e.b.key);
        if (ra === rb) { if (!e.flush) loops.push(e); } else { parent.set(ra, rb); tree.push(e); }
      }
      const adj = new Map();
      for (const e of tree) { (adj.get(e.a.key) || adj.set(e.a.key, []).get(e.a.key)).push([e.a, e.ca, e.b, e.cb]); (adj.get(e.b.key) || adj.set(e.b.key, []).get(e.b.key)).push([e.b, e.cb, e.a, e.ca]); }
      const gs = F.gaps.filter(g => g.ax === ax);
      const clear = gs.filter(g => find(g.a.key) === find(g.b.key));
      const free = gs.filter(g => find(g.a.key) !== find(g.b.key)), spans = [];
      for (const lo of free) for (const hi of free) if (hi.ca > lo.cb - EPS && find(lo.b.key) === find(hi.a.key) && find(lo.a.key) === find(hi.b.key)) spans.push([lo, hi, find(lo.b.key)]);
      return { ax, tree, loops, adj, clear, spans };
    });
    const order = inst.slice().sort((p, q) => q.ext[0] * q.ext[1] * q.ext[2] - p.ext[0] * p.ext[1] * p.ext[2]);
    let seed = 20261112;
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed + 0.5) / 4294967296; };
    const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
    const stats = new Map();
    const note = (key, v, info) => { let s = stats.get(key); if (!s) stats.set(key, s = Object.assign({ v: [] }, info)); s.v.push(v); };
    for (let t = 0; t < o.trials; t++) {
      const err = new Map(inst.map(n => [n.key, n.tol.map(tl => gauss() * tl / 2)]));
      for (const A of axes) {
        const ax = A.ax, shift = new Map();
        const at = (n, c) => (shift.get(n.key) || 0) + (n.ext[ax] > EPS ? err.get(n.key)[ax] * (c - n.min[ax]) / n.ext[ax] : 0);
        for (const root of order) {
          if (shift.has(root.key)) continue;
          shift.set(root.key, 0);
          const q = [root];
          while (q.length) { const u = q.shift(); for (const [, cu, v, cv] of A.adj.get(u.key) || []) { if (shift.has(v.key)) continue; shift.set(v.key, 0); shift.set(v.key, at(u, cu) - at(v, cv)); q.push(v); } }
        }
        for (const e of A.loops) note('L' + ax + e.a.key + e.b.key + e.ca, at(e.b, e.cb) - at(e.a, e.ca), { kind: 'loop', ax, e });
        for (const e of A.clear) note('C' + ax + e.a.key + e.b.key + e.ca, e.g + at(e.b, e.cb) - at(e.a, e.ca), { kind: 'clearance', ax, e });
        for (const [lo, hi, comp] of A.spans) note('S' + ax + lo.a.key + lo.b.key + hi.b.key + lo.ca + hi.ca, lo.g + at(lo.b, lo.cb) - at(lo.a, lo.ca) + hi.g + at(hi.b, hi.cb) - at(hi.a, hi.ca), { kind: 'float', ax, e: lo, e2: hi, comp });
      }
    }
    const found = [];
    for (const s of stats.values()) {
      const v = s.v.slice().sort((p, q) => p - q), n = v.length;
      if (s.kind === 'loop') {
        const off = v.map(Math.abs).sort((p, q) => p - q);
        s.rate = off.filter(x => x > o.loop).length / n; s.p90 = off[Math.floor(n * 0.9)];
        s.bad = s.rate >= o.loop_rate;
      } else {
        s.nominal = s.kind === 'float' ? s.e.g + s.e2.g : s.e.g;
        s.rate = v.filter(x => x <= 1e-4).length / n;
        s.p5 = v[Math.floor(n * 0.05)];                     // the clearance left in the tightest 1 build in 20
        s.need = s.nominal - s.p5;                          // clearance that would still be open in 19 of 20
        s.bad = s.rate >= o.clearance_rate;
      }
      found.push(s);
    }
    return { trials: o.trials, saw: o.saw, thickness: o.thickness, fits: found, bad: found.filter(s => s.bad) };
  }
  function jointSet(plan) {
    const joined = new Set();
    for (const j of plan.joints || []) { const ids = (j.parts || []).map(String); for (const a of ids) for (const b of ids) if (a !== b) joined.add(a + '~' + b); }
    return joined;
  }
  function shopErrorChecks(M, plan, cfg, warn, pass, out, faces) {
    const opts = { faces };
    if (cfg.saw_error != null) opts.saw = parseLen(cfg.saw_error);
    if (cfg.thickness_error != null) opts.thickness = parseLen(cfg.thickness_error);
    const R = shopSweep(M, plan, opts);
    const nm = n => '#' + n.p.id + ' ' + n.p.name + (n.p.instances.length > 1 ? ' (' + (n.I.index + 1) + ')' : '');
    const f64 = x => fmt(x, { denom: 64 });
    const pct = r => Math.round(r * 100) + '%';
    const up32 = x => Math.ceil(x * 32 - 1e-6) / 32;
    const said = new Set();
    for (const s of R.bad.sort((p, q) => q.rate - p.rate)) {
      // one warning per loose assembly (a shelf and its glued-on edge strip float together) and per pair
      const ids = [...new Set(s.kind === 'float' ? [s.e.b.p.id, s.e.a.p.id, s.e2.b.p.id] : [s.e.a.p.id, s.e.b.p.id])];
      const k = s.kind + s.ax + (s.kind === 'float' ? s.comp.split('#')[0] : ids.join('~'));
      if (said.has(k)) continue; said.add(k);
      const along = AX[s.ax];
      if (s.kind === 'clearance')
        warn('fragile-fit', nm(s.e.a) + ' and ' + nm(s.e.b) + ' are ' + f64(s.nominal) + ' apart along ' + along + ', and nothing joins them. With ordinary shop error (cuts off by up to ' + f64(R.saw) + ', thickness by ' + f64(R.thickness) + ') the gap closes in ' + pct(s.rate) + ' of ' + R.trials + ' simulated builds. Leave at least ' + f64(up32(s.need)) + ', or say in the steps to fit it after assembly.', ids);
      else if (s.kind === 'float')
        warn('fragile-fit', '#' + s.e.b.p.id + ' ' + s.e.b.p.name + ' has ' + f64(s.nominal) + ' to spare between ' + nm(s.e.a) + ' and ' + nm(s.e2.b) + ' along ' + along + '. With ordinary shop error (cuts off by up to ' + f64(R.saw) + ', thickness by ' + f64(R.thickness) + ') it will not fit in ' + pct(s.rate) + ' of ' + R.trials + ' simulated builds. Leave at least ' + f64(up32(s.need)) + ' in all, or cut it to fit the assembled opening.', ids);
      else
        warn('stack-up', nm(s.e.a) + ' and ' + nm(s.e.b) + ' meet along ' + along + ' at the end of a chain of parts, and ordinary shop error (cuts off by up to ' + f64(R.saw) + ', thickness by ' + f64(R.thickness) + ') leaves them more than ' + f64(SHOP.loop) + ' out in ' + pct(s.rate) + ' of ' + R.trials + ' simulated builds (' + f64(s.p90) + ' in 1 build in 10). Say in the steps to cut one of them to fit after the other is in place.', ids);
    }
    out.stats.shop = { trials: R.trials, fits: R.fits.length, fragile: R.bad.length,
      worst: R.fits.slice().sort((p, q) => q.rate - p.rate).slice(0, 8).map(s => ({ kind: s.kind, axis: AX[s.ax], parts: s.kind === 'float' ? [s.e.a.p.id, s.e.b.p.id, s.e2.b.p.id] : [s.e.a.p.id, s.e.b.p.id], rate: s.rate })) };
    if (R.fits.length && !R.bad.length) pass('shop-error', R.fits.length + ' fits hold in ' + R.trials + ' simulated builds with ordinary shop error (cuts off by up to ' + f64(R.saw) + ', thickness by ' + f64(R.thickness) + '): every clearance stays open and every closed loop stays within ' + f64(SHOP.loop) + '.');
  }
  // ---- Strength and stability: shelf sag, tip-over, wood movement ----
  // Wood Handbook (FPL-GTR-282, 2021): E is the modulus of elasticity at 12% moisture (table 5-3a,
  // psi); ct the tangential shrinkage per 1% change in moisture (table 4-5, flatsawn, the worst
  // case); density lb/cu in. Sheet goods from maker typicals.
  const WOODS = [
    [/mdf|hdf|particle|melamine/, { E: 400000, ct: 0, d: 48 / 1728, sheet: true }],
    [/ply|baltic/, { E: 1200000, ct: 0, d: 42 / 1728, sheet: true }],
    [/hardboard|pegboard/, { E: 500000, ct: 0, d: 60 / 1728, sheet: true }],
    [/steel/, { E: 29e6, ct: 0, d: 0.284, metal: true }],
    [/white oak/, { E: 1780000, ct: 0.00365, d: 47 / 1728 }],
    [/red oak|\boak/, { E: 1820000, ct: 0.00369, d: 44 / 1728 }],
    [/soft maple/, { E: 1640000, ct: 0.00285, d: 38 / 1728 }],
    [/maple/, { E: 1830000, ct: 0.00353, d: 44 / 1728 }],
    [/cherry/, { E: 1490000, ct: 0.00248, d: 35 / 1728 }],
    [/walnut/, { E: 1680000, ct: 0.00274, d: 38 / 1728 }],
    [/ash/, { E: 1740000, ct: 0.00274, d: 41 / 1728 }],
    [/poplar/, { E: 1580000, ct: 0.00289, d: 29 / 1728 }],
    [/birch/, { E: 2010000, ct: 0.00338, d: 43 / 1728 }],
    [/douglas|fir/, { E: 1950000, ct: 0.00267, d: 32 / 1728 }],
    [/pine|spruce|cedar/, { E: 1240000, ct: 0.00212, d: 25 / 1728 }]
  ];
  function wood(p) {
    const m = String(p.material || p.mat || '').toLowerCase();
    for (const [re, v] of WOODS) if (re.test(m)) return Object.assign({ known: true }, v);
    return { E: 1500000, ct: 0.0033, d: 40 / 1728, known: false, sheet: p.stock === 'sheet' };
  }
  const STRENGTH = { tip_fail: false, shelf_load: 25, sag_per_ft: 0.02, mc_swing: 4, tilt: 1.5, child: 60, push: 10, hand: 56, fill: 8.5 / 1728, csu_height: 27 };
  const instVol = I => (I.solid && I.solid.cells || []).reduce((a, c) => a + vol(c), 0);
  const centre = b => [0, 1, 2].map(k => (b.min[k] + b.max[k]) / 2);
  // the axis along which a part's bbox measures len
  const axisOf = (b, len, not) => { let best = -1, d = 1e-3; for (let k = 0; k < 3; k++) { if (k === not) continue; const e = b.max[k] - b.min[k]; if (Math.abs(e - len) < d) { d = Math.abs(e - len); best = k; } } return best; };

  // Shelf sag: a horizontal shelf carrying books between supports, with the edge strips and rails
  // glued to it counted in its section. Deflection 5wL^4/384EI against the Sagulator's 0.02" per foot.
  function sagChecks(M, plan, cfg, warn, pass, joined) {
    const o = Object.assign({}, STRENGTH, cfg);
    const all = [];
    for (const p of M.parts) if (p.shape && p.shape.length) for (const I of p.instances) if (I.pre && I.pre.bbox) all.push({ p, I, b: I.pre.bbox });
    let n = 0;
    for (const S of all) {
      const p = S.p, load = p.load != null ? Number(p.load) : (/shel(f|ves)/i.test(p.name) && !/strip|pin|edg|support|cleat/i.test(p.name) ? o.shelf_load : null);
      if (load == null || p.isHardware || p.t == null) continue;
      const b = S.b, ext = [0, 1, 2].map(k => b.max[k] - b.min[k]);
      if (Math.abs(ext[2] - p.t) > 1e-3) continue;               // lying flat
      const ax = ext[0] >= ext[1] ? 0 : 1, ox = 1 - ax, L0 = ext[ax];
      if (L0 < 12) continue;
      const stiff = [], cover = [];
      for (const O of all) {
        if (O === S || O.p.isHardware && O.p.id === p.id) continue;
        const ob = O.b, ov = [0, 1, 2].map(k => Math.min(b.max[k], ob.max[k]) - Math.max(b.min[k], ob.min[k]));
        if (ov.some(v => v < -1e-4)) continue;                    // not touching
        const glued = joined.has(p.id + '~' + O.p.id) && !O.p.isHardware;
        // an edge strip or rail glued along it, no taller than 4", stiffens it; a back or side panel does not
        if (glued && ov[ax] >= 0.8 * L0 && ob.max[ax] - ob.min[ax] <= L0 + 2 && ob.max[2] - ob.min[2] <= 4) { stiff.push(O); continue; }
        // carried from below (a rail, pins, a cleat) or at the ends (dados, the sides)
        const below = Math.abs(ob.max[2] - b.min[2]) < 1e-3 && ov[ox] > 1e-3 || ob.min[2] < b.min[2] - 1e-3 && ob.max[2] > b.min[2] + 1e-3 && ov[ax] < L0 - 1e-3;
        if (!below) continue;
        let lo = Math.max(b.min[ax], ob.min[ax]), hi = Math.min(b.max[ax], ob.max[ax]);
        if (hi - lo > L0 * 0.5) continue;                         // a back or a long panel beside it holds no span
        cover.push([lo, hi]);
      }
      if (cover.length < 2) continue;
      cover.sort((x, y) => x[0] - y[0]);
      let span = 0, last = cover[0][1];
      for (const [lo, hi] of cover.slice(1)) { if (lo > last) span = Math.max(span, lo - last); last = Math.max(last, hi); }
      if (span < 12) continue;
      // transformed section about the combined neutral axis
      const W0 = wood(p), parts = [{ w: ext[ox], h: ext[2], z: (b.min[2] + b.max[2]) / 2, n: 1 }];
      for (const O of stiff) { const ob = O.b; parts.push({ w: ob.max[ox] - ob.min[ox], h: ob.max[2] - ob.min[2], z: (ob.min[2] + ob.max[2]) / 2, n: wood(O.p).E / W0.E }); }
      const A = parts.reduce((s, q) => s + q.n * q.w * q.h, 0), zc = parts.reduce((s, q) => s + q.n * q.w * q.h * q.z, 0) / A;
      const Ieq = parts.reduce((s, q) => s + q.n * (q.w * q.h ** 3 / 12 + q.w * q.h * (q.z - zc) ** 2), 0);
      const w = load * (ext[ox] / 12) / 12;                       // lb per inch of span
      const sag = 5 * w * span ** 4 / (384 * W0.E * Ieq), limit = o.sag_per_ft * span / 12;
      n++;
      if (sag > limit) warn('shelf-sag', '#' + p.id + ' ' + p.name + ' sags ' + sag.toFixed(3) + '" over its ' + fmt(span) + ' span under ' + load + ' lb per sq ft (books), more than the ' + (limit).toFixed(3) + '" (0.02" per foot) a shelf can sag before it shows. ' + (sag > limit * 3 ? 'Add a support under the middle, ' : '') + 'Glue a deeper edge strip under the front, use thicker or stiffer stock, or shorten the span. Sag also grows about half again over the years under a steady load.', [p.id]);
      else S.sagOK = { sag, limit };
    }
    const ok = all.filter(S => S.sagOK && S.I.index === 0);
    if (ok.length) pass('shelf-sag', ok.length + (ok.length > 1 ? ' shelves carry' : ' shelf carries') + ' books (' + o.shelf_load + ' lb per sq ft) within 0.02" per foot of sag: ' + ok.map(S => '#' + S.p.id + ' ' + S.sagOK.sag.toFixed(3) + '"').join(', ') + '.');
  }

  // Load path: every part that carries weight (a top, a shelf, a case bottom, slats, a seat) has to
  // bear on wood under it somewhere: a dado or groove shoulder, a rail, a cleat, shelf pins, a tenon in its
  // mortise, or the floor. Or else be held by screws, bolts, dowels or tenons running across into
  // the parts beside it, which carry it in shear. A part held only by glue (and the brads the steps
  // shoot) hangs its load on the glue line: a bottom in rabbets that open downward is the classic case.
  // Each carrier is probed on a grid over its footprint: from the bottom up to the first wood of its
  // own, then just under that, so a shelf end sitting in a dado finds the dado's shoulder.
  const LOAD_CARRIER = /shel(f|ves)|\btops?\b|bottoms?\b|seats?\b|slats?\b|deck|floor|tray|platform|benchtop|tabletop/i;
  const NOT_CARRIER = /rail|stretcher|apron|strip|edg|cleat|pin|support|frame|\bcap\b|plug|stop|button|nailer|lamination|batten|moulding|molding|trim|front|back\b|side/i;
  function loadPathChecks(M, plan, warn, pass) {
    const holdsAt = (I, q) => I.bbox && inside(q, { min: I.bbox.min.map(v => v - 1e-4), max: I.bbox.max.map(v => v + 1e-4) }) &&
      I.adds.some(a => inside(q, { min: a.min.map(v => v - 1e-4), max: a.max.map(v => v + 1e-4) })) && !I.cuts.some(c => inside(q, c)) && !shapedAway(I.shp, q, I.tenons);
    const heldBy = q => { for (const o of M.parts) { if (!o.shape || !o.shape.length) continue; for (const K of o.instances) if (holdsAt(K, q)) return o; } return null; };
    let floor = Infinity;
    for (const p of M.parts) for (const I of p.instances) if (I.bbox) floor = Math.min(floor, I.bbox.min[2]);
    // parts tied to a carrier by something that works in shear: a horizontal screw, bolt or dowel, or a tenon
    const shear = new Map();
    const tie = (a, b, why) => { if (a === b) return; (shear.get(a) || shear.set(a, new Map()).get(a)).set(b, why); };
    for (const b of expandBores(plan)) {
      if (b.kind === 'hole' || !b.v || Math.abs(b.v[2]) > 0.5) continue;
      const len = parseLen(b.len != null ? b.len : b.depth), held = new Set();
      for (let s = 1 / 32; s < len; s += 1 / 16) { const h = heldBy(along(b.at, b.v, s)); if (h) held.add(h.id); }
      const ids = [...held];
      for (const a of ids) for (const c of ids) tie(a, c, b.kind + ' ' + b.id);
    }
    for (const j of plan.joints || []) if (/tenon|dowel|domino|biscuit|bridle|dovetail/.test(j.type || '')) {
      const ids = (j.parts || []).map(String);
      for (const a of ids) for (const c of ids) tie(a, c, j.id + ' ' + j.type);
    }
    const ok = [];
    for (const p of M.parts) {
      if (p.isHardware || !p.shape || !p.shape.length || !LOAD_CARRIER.test(p.name || '') || NOT_CARRIER.test(p.name || '') || p.t == null) continue;
      if (p.load === 0) continue;
      const I = p.instances[0], b = I && I.bbox;
      if (!b) continue;
      const ext = [0, 1, 2].map(k => b.max[k] - b.min[k]);
      if (Math.abs(ext[2] - p.t) > 1e-3 || ext[0] < 3 || ext[1] < 3) continue;     // lying flat, not a stick
      if (b.min[2] <= floor + 1e-3) { ok.push(p); continue; }
      // each part reaching below the carrier's underside, under its footprint, probed over the overlap
      const on = new Set();
      for (const o of M.parts) {
        if (o === p || !o.shape || !o.shape.length || on.has(o.id)) continue;
        for (const K of o.instances) {
          const kb = K.bbox;
          if (!kb || kb.min[2] > b.min[2] + 1e-3 || kb.max[2] < b.min[2] - 1e-3) continue;
          const lo = [0, 1].map(k => Math.max(b.min[k], kb.min[k])), hi = [0, 1].map(k => Math.min(b.max[k], kb.max[k]));
          if (hi[0] - lo[0] < 1e-3 || hi[1] - lo[1] < 1e-3) continue;
          const N = 4;
          for (let i = 0; i <= N && !on.has(o.id); i++) for (let k = 0; k <= N && !on.has(o.id); k++) {
            const x = lo[0] + (hi[0] - lo[0]) * (0.02 + 0.96 * i / N), y = lo[1] + (hi[1] - lo[1]) * (0.02 + 0.96 * k / N);
            let z = b.min[2] + 1 / 64;
            while (z < b.max[2] && !holdsAt(I, [x, y, z])) z += 1 / 32;
            if (z < b.max[2] && holdsAt(K, [x, y, z - 1 / 32])) on.add(o.id);
          }
          if (on.has(o.id)) break;
        }
      }
      if (on.size) { ok.push(p); continue; }
      const tied = shear.get(String(p.id));
      if (tied && tied.size) { ok.push(p); continue; }
      warn('load-path', '#' + p.id + ' ' + p.name + ' has nothing under it to bear on: no shoulder, rail, cleat, pins or floor, and no screw, bolt, dowel or tenon across into the parts that hold it. Its load hangs on the glue. Put it in dados or grooves, rabbets that open upward, or on a cleat or rail, or screw through the parts beside it.', [p.id]);
    }
    if (ok.length) pass('load-path', ok.length + ' load-carrying part' + (ok.length > 1 ? 's bear' : ' bears') + ' on wood under ' + (ok.length > 1 ? 'them' : 'it') + ' or on screws, bolts, dowels or tenons in shear: ' + ok.map(p => '#' + p.id).join(', ') + '.');
  }

  // Door sweep: each leaf turned about its hinge edge, outward, in 5° steps to the hinge's opening
  // angle (from its name, 110° for most cup hinges; 95° when it gives none), sampled over its width,
  // height and both faces against every other part. It finds what stands in the arc: a neighbouring
  // door's pull, a moulding or rail proud of the face, a part in front. The pivot is the leaf's front
  // hinge-edge corner, a fair stand-in for a cup hinge, whose own reveals the door checks already prove.
  function sweepChecks(M, plan, warn, pass) {
    const holdsAt = (I, q) => I.bbox && inside(q, { min: I.bbox.min.map(v => v - 1e-4), max: I.bbox.max.map(v => v + 1e-4) }) &&
      I.adds.some(a => inside(q, a)) && !I.cuts.some(c => inside(q, c)) && !shapedAway(I.shp, q, I.tenons);
    const touches = (A, B) => [0, 1, 2].every(k => A.min[k] <= B.max[k] + 1 / 32 && B.min[k] <= A.max[k] + 1 / 32);
    let swung = 0;
    const hit = [];
    for (const d of plan.doors || []) {
      const s = hingeSpec(d.hinge) || {}, angle = Math.min(180, +((String(s.name || (typeof d.hinge === 'string' ? d.hinge : '')).match(/(\d{2,3})\s*°/) || [])[1]) || 95);
      const op = d.opening || {}, W = parseLen(op.w), H = parseLen(op.h);
      if (!(W > 0 && H > 0)) continue;
      const ats = Array.isArray(op.at && op.at[0]) ? op.at : [op.at || [0, 0, 0]];
      const leafIds = [].concat(d.leaves || []).map(String), hingeIds = new Set([].concat(d.hinges || []).map(String));
      for (const at0 of ats) {
        const at = at0.map(parseLen);
        const leaves = [];
        for (const id of leafIds) for (const I of (M.byId[id] || { instances: [] }).instances) {
          const b = I.bbox; if (!b) continue;
          const c = [0, 1, 2].map(k => (b.min[k] + b.max[k]) / 2);
          if (c[0] > at[0] - 3 && c[0] < at[0] + W + 3 && c[2] > at[2] - 3 && c[2] < at[2] + H + 3 && c[1] > at[1] - 3 && c[1] < at[1] + 2) leaves.push({ p: M.byId[id], I, b });
        }
        leaves.sort((a, c) => a.b.min[0] - c.b.min[0]);
        leaves.forEach((L, i) => {
          const left = d.hinged === 'left' || (d.hinged === 'pair' && i === 0);
          const right = d.hinged === 'right' || (d.hinged === 'pair' && i === leaves.length - 1 && i > 0);
          if (!left && !right) return;
          const b = L.b, w = b.max[0] - b.min[0], t = b.max[1] - b.min[1], px = left ? b.min[0] : b.max[0], py = b.min[1], sx = left ? 1 : -1;
          // what moves with the leaf (its hinges, pull and any part fixed to it) and the leaf itself stay out of the test
          const skip = new Set([L.I]);
          for (const o of M.parts) for (const K of o.instances) if (K.bbox && (hingeIds.has(String(o.id)) || o.isHardware && touches(K.bbox, b))) skip.add(K);
          let found = null;
          for (let deg = 5; deg <= angle + 1e-9 && !found; deg += 5) {
            const th = deg * Math.PI / 180, c = Math.cos(th), sn = Math.sin(th);
            for (let iu = 1; iu <= 8 && !found; iu++) for (let iz = 0; iz <= 6 && !found; iz++) for (const dy of [0.02, t - 0.02]) {
              const dx = w * iu / 8 - 0.02, z = b.min[2] + 0.02 + (b.max[2] - b.min[2] - 0.04) * iz / 6;
              const q = [px + sx * (dx * c + dy * sn), py - dx * sn + dy * c, z];
              for (const o of M.parts) {
                if (!o.shape || !o.shape.length) continue;
                for (const K of o.instances) if (!skip.has(K) && holdsAt(K, q)) { found = { o, deg }; break; }
                if (found) break;
              }
              if (found) break;
            }
          }
          if (found) {
            hit.push(L.p.id);
            warn('door-sweep', '#' + L.p.id + ' ' + L.p.name + ' hits #' + found.o.id + ' ' + found.o.name + ' ' + found.deg + '° into its swing (the ' + (s.name || 'hinge') + ' opens to ' + angle + '°). Move or shorten what stands in the arc, hinge the door on the other side, or use a hinge that opens less.', [L.p.id, found.o.id]);
          }
          else swung++;
        });
      }
    }
    if (swung && !hit.length) pass('door-sweep', swung + ' door' + (swung > 1 ? 's swing' : ' swings') + ' open to the hinge\'s full angle clear of every other part.');
  }

  // The modeled parts of each drawer opening (box and front copies inside it) and how far the drawer
  // runs out on its slides: the slide's length (3/4 of it for a centre-mount), at most the box depth.
  function drawerOpenings(plan, items) {
    const out = [];
    for (const d of plan.drawers || []) {
      const s = slideSpec(d.slide) || {}, ats = d.opening && d.opening.at ? (Array.isArray(d.opening.at[0]) ? d.opening.at : [d.opening.at]) : [];
      const boxIds = [].concat(d.box || []).map(String), ids = boxIds.concat(d.front && d.front.part ? [String(d.front.part)] : []);
      for (const at of ats) {
        const a = at.map(parseLen), w = parseLen(d.opening.w), h = parseLen(d.opening.h);
        const mine = items.filter(S => ids.includes(String(S.p.id)) && (c => c[0] > a[0] - EPS && c[0] < a[0] + w + EPS && c[2] > a[2] - 1 && c[2] < a[2] + h + 1)(centre(S.b)));
        if (!mine.length) continue;
        const box = mine.filter(S => boxIds.includes(String(S.p.id)));
        const bb = unionBox((box.length ? box : mine).map(S => S.b)), depth = bb.max[1] - bb.min[1];
        const run = s.kind === 'center' ? 0.75 * depth : s.kind === 'wood' || !s.kind ? depth : Math.min(parseLen(d.length || depth), depth);
        out.push({ d, a, mine, box, bb, depth, run });
      }
    }
    return out;
  }

  // Tip-over: a free-standing piece 27" or taller with drawers or doors is a clothing storage unit
  // (16 CFR 1261, ASTM F2057-23) and must stand with every drawer and door open: filled with
  // 8.5 lb per cu ft of clothes, pushed with 10 lb at the highest hand-hold up to 56", and with a
  // 60 lb child hanging on the front of the drawer most likely to tip it, with the back raised as
  // on carpet (about 1.5 degrees). Any other piece 27" or taller must stand the 10 lb push. A
  // failure is an error: an anchor strap is required as well, never instead.
  function tipChecks(M, plan, cfg, err, warn, pass) {
    const o = Object.assign({}, STRENGTH, cfg);
    const meta = plan.meta || {};
    if (/wall|built/i.test(String(meta.mount || ''))) return;   // anchored to the building
    if (M.parts.some(p => /french cleat|hanging cleat|wall rail|wall cleat/i.test(p.name || ''))) return;
    const all = [];
    for (const p of M.parts) if (p.shape && p.shape.length && !p.isHardware) for (const I of p.instances) if (I.pre && I.pre.bbox) all.push({ p, I, b: I.pre.bbox, m: instVol(I) * wood(p).d });
    if (!all.length) return;
    const z0 = Math.min(...all.map(S => S.b.min[2])), H = Math.max(...all.map(S => S.b.max[2])) - z0;
    if (H < o.csu_height) return;
    if (all.reduce((t, S) => t + S.m, 0) < 30) return;          // F2057 scope: 30 lb and up
    const floor = all.filter(S => S.b.min[2] - z0 < 1 / 16);
    const yF = Math.min(...floor.map(S => S.b.min[1]));         // front edge of what stands on the floor
    const th = o.tilt * Math.PI / 180;
    // moment about the front tipping edge, positive holds it down: lb-in
    const mom = (m, y, z) => m * ((y - yF) * Math.cos(th) - (z - z0) * Math.sin(th));
    // drawers: the parts of each opening move forward by the slide's travel
    const moving = new Map(), drawers = [];
    for (const { d, a, mine, bb, depth, run } of drawerOpenings(plan, all)) {
      // F2057 opens each drawer two-thirds of the way it can travel, or to its stop if that comes first
      const travel = 2 / 3 * run;
      const fill = Math.max(0, bb.max[0] - bb.min[0] - 1) * Math.max(0, depth - 1) * Math.max(0, bb.max[2] - bb.min[2] - 0.75) * o.fill;
      const front = Math.min(...mine.map(S => S.b.min[1])) - travel;
      drawers.push({ parts: mine, bank: a[0].toFixed(2), lock: !!d.interlock, name: d.name || 'drawer', travel, fill, fillAt: [0, (bb.min[1] + bb.max[1]) / 2 - travel, (bb.min[2] + bb.max[2]) / 2], front, z: Math.max(...mine.map(S => S.b.max[2])) });
      for (const S of mine) moving.set(S, travel);
    }
    // doors swing open 90 degrees: the leaf's weight moves out in front by half its width
    for (const d of plan.doors || []) for (const id of [].concat(d.leaves || []).map(String)) for (const S of all) if (String(S.p.id) === id) moving.set(S, (S.b.max[0] - S.b.min[0]) / 2 + (S.b.max[1] - S.b.min[1]));
    const csu = drawers.length > 0 || (plan.doors || []).length > 0;
    const weight = all.reduce((s, S) => s + S.m, 0);
    const hand = Math.min(H, o.hand), push = o.push * hand;
    // the piece with the drawers in open pulled out (doors always open), those in full filled
    const inDrawer = new Set(drawers.flatMap(D => D.parts));
    const stand = (open, full) => all.reduce((t, S) => { const c = centre(S.b), out = inDrawer.has(S) ? (open.some(D => D.parts.includes(S)) ? moving.get(S) : 0) : moving.get(S) || 0; return t + mom(S.m, c[1] - out, c[2]); }, 0)
      + full.reduce((t, D) => t + mom(D.fill, D.fillAt[1], D.fillAt[2]), 0);
    const tests = [], risks = [];
    if (csu) {
      // an interlock lets one drawer of its bank out at a time; the worst drawer of each bank is open
      const lock = drawers.length && drawers.every(D => D.lock);
      const banks = [...new Set(drawers.map(D => D.bank))];
      const worstOf = (bank, but) => drawers.filter(D => D.bank === bank && D !== but).reduce((a, D) => { const m = stand([D], [D]); return !a || m < a.m ? { D, m } : a; }, null);
      const lockedOpen = except => banks.filter(k => !except || k !== except.bank).map(k => worstOf(k)).filter(Boolean).map(x => x.D);
      const open = lock ? lockedOpen() : drawers;
      const which = lock ? 'the worst drawer of each bank open and filled with clothes (the interlock keeps the rest shut)' : 'every drawer' + ((plan.doors || []).length ? ' and door' : '') + ' open and filled with clothes';
      const m0 = stand(open, open);
      tests.push({ name: which + ' (' + o.fill * 1728 + ' lb per cu ft)', m: m0 });
      tests.push({ name: which + ', and a ' + o.push + ' lb push at ' + fmt(hand) + ' high', m: m0 - push });
      if (drawers.length) for (const D of drawers) {
        const others = lock ? lockedOpen(D) : [];
        for (const filled of [false, true]) tests.push({ name: 'a ' + o.child + ' lb child hanging on the front of ' + D.name + ', pulled out' + (filled ? ' and full' : '') + (lock ? '' : ', the others shut'), m: stand([D].concat(others), filled ? [D].concat(others) : []) + mom(o.child, D.front, D.z) });
        // F2057-23 may hang the child with every drawer open as well; until its text is checked
        // this is a warning
        if (!lock) for (const filled of [false, true]) risks.push({ name: 'a ' + o.child + ' lb child hanging on ' + D.name + ' with every drawer pulled out' + (filled ? ' and full' : ''), m: stand(drawers, filled ? drawers : []) + mom(o.child, D.front, D.z) });
      } else tests.push({ name: 'a ' + o.child + ' lb child hanging on an open door', m: stand([], []) + Math.min(...[...moving.keys()].map(S => mom(o.child, S.b.min[1] - moving.get(S) - 0.75, S.b.max[2]))) });
    } else tests.push({ name: 'a ' + o.push + ' lb push at ' + fmt(hand) + ' high', m: stand([], []) - push });
    const worst = tests.reduce((a, t) => (t.m < a.m ? t : a));
    const lbft = x => (x / 12).toFixed(1) + ' lb-ft';
    const rule = csu ? 'ASTM F2057-23 (16 CFR 1261), the back raised ' + o.tilt + '° as on carpet' : 'the ASTM F2057-23 push test, the back raised ' + o.tilt + '° as on carpet';
    // outside F2057's scope (no drawers or doors) a tall piece that tips is a warning
    if (worst.m < 0 && !csu) warn('tip-risk', 'Tips over with ' + worst.name + ': about ' + Math.round(weight) + ' lb of wood, ' + lbft(-worst.m) + ' past its front edge (the ASTM F2057-23 push test, the back raised ' + o.tilt + '° as on carpet). Anchor it to the wall, or make it deeper or heavier at the bottom.', []);
    // a warning until the F2057-23 test method is read and confirmed (Mike, 2026-11-12); then an error
    else if (worst.m < 0) (o.tip_fail ? err : warn)('tip-over', 'Tips over with ' + worst.name + ': about ' + Math.round(weight) + ' lb of wood, ' + lbft(-worst.m) + ' past its front edge (' + rule + '). Move weight low and back, bring the base out to the front, make the case deeper or the drawers shorter' + (drawers.length && drawers.every(D => D.lock) ? '' : ', or add an interlock (drawers.interlock) so one drawer of each bank opens at a time') + '. An anti-tip strap must be included as well, never instead.', []);
    else if (worst.m >= 0) {
      const risk = risks.length ? risks.reduce((a, t) => (t.m < a.m ? t : a)) : null;
      if (risk && risk.m < 0) warn('tip-risk', 'Tips over with ' + risk.name + ', ' + lbft(-risk.m) + ' past its front edge. ASTM F2057-23 may test this way; an interlock (one drawer out at a time) or a deeper, bottom-heavy case would make it safe. Include an anti-tip strap either way.', []);
      pass('tip-over', 'Stands under ' + rule + ': about ' + Math.round(weight) + ' lb of wood; the worst case, ' + worst.name + ', still holds ' + lbft(worst.m) + ' to spare.');
    }
  }

  // Wood movement: a solid part that floats (a panel in its grooves, an inset front) needs room to
  // swell across its grain. Wood Handbook flatsawn shrinkage per 1% moisture, times the seasonal
  // swing indoors (about 4%: 6% in winter heat to 10% in summer).
  function movementChecks(M, plan, cfg, warn, pass, F) {
    const o = Object.assign({}, STRENGTH, cfg);
    let n = 0;
    const said = new Set();
    for (const p of M.parts) {
      if (p.isHardware || p.stock !== 'solid' || p.w == null || !p.shape || !p.shape.length) continue;
      const W = wood(p);
      if (!W.ct || p.w < 3) continue;
      const move = p.w * W.ct * o.mc_swing;
      for (const I of p.instances) {
        if (!I.pre || !I.pre.bbox) continue;
        const ax = axisOf(I.pre.bbox, p.w, axisOf(I.pre.bbox, p.t));
        if (ax < 0) continue;
        const sides = [0, 1].map(hi => [...F.links, ...F.gaps].filter(f => f.ax === ax && (hi ? f.a.I === I : f.b.I === I) && (hi ? f.b : f.a).p.id !== p.id));
        if (sides.some(s => !s.length)) continue;               // free on one side: it can move
        const room = sides.map(s => Math.min(...s.map(f => f.g)));
        const total = room[0] + room[1];
        const floatJoint = (plan.joints || []).some(j => (j.parts || []).map(String).includes(String(p.id)) && /float|panel/i.test((j.type || '') + ' ' + (j.title || '')));
        if (total <= 1e-4 && !floatJoint) continue;              // glued in tight: the cross-grain glue check covers it
        n++;
        if (total < move / 2 - 1e-4 && !said.has(p.id)) {
          said.add(p.id);
          warn('wood-movement', '#' + p.id + ' ' + p.name + ' is ' + fmt(p.w) + ' wide across the grain in ' + (p.material || 'solid wood') + ', which moves about ' + fmt(move, { denom: 64 }) + ' between winter and summer, but it has ' + (total > 1e-4 ? 'only ' + fmt(total, { denom: 64 }) : 'no room') + ' to grow along ' + AX[ax] + '. Leave at least ' + fmt(Math.ceil(move / 2 * 64) / 64, { denom: 64 }) + ' in all (half the swing, built at average humidity), or make it from plywood or quartersawn stock.', [p.id]);
        }
      }
    }
    if (n) pass('wood-movement', n + ' floating solid-wood part' + (n > 1 ? 's have' : ' has') + ' room to move across the grain through a ' + o.mc_swing + '% seasonal swing in moisture.');
  }
  // ---- Drawer paths: every drawer opens all the way ----
  // A drawer's box and front move straight out on the slides. They clear if the box each of their cells
  // sweeps crosses no other wood by more than 1/32" in every direction (less is a lattice step on a
  // curve or a face it slides along).
  const PATH_MIN = 1 / 32;
  const bodyCells = I => (I.solid && I.solid.cells || []);
  // what the moving instances hit going out along axis ax (sg the sign) over reach inches
  function pathBlock(moving, placed, ax, sg, reach) {
    let hit = null;
    for (const A of moving) for (const a of bodyCells(A.I)) {
      const E = { min: a.min.slice(), max: a.max.slice() };
      if (sg > 0) E.max[ax] = a.max[ax] + reach; else E.min[ax] = a.min[ax] - reach;
      for (const P of placed) {
        if (!P.I.bbox || !inter(E, P.I.bbox)) continue;
        for (const b of bodyCells(P.I)) {
          let ok = true;
          for (let k = 0; k < 3 && ok; k++) ok = Math.min(E.max[k], b.max[k]) - Math.max(E.min[k], b.min[k]) > PATH_MIN;
          if (!ok) continue;
          const at = Math.max(0, sg > 0 ? b.min[ax] - a.max[ax] : a.min[ax] - b.max[ax]);
          if (!hit || at < hit.at) hit = { by: P, into: A, at };
        }
      }
    }
    return hit;
  }
  function pathChecks(M, plan, err, pass) {
    const items = [];
    for (const p of M.parts) if (p.shape && p.shape.length && !p.isHardware) for (const I of p.instances) if (I.solid && I.solid.bbox) items.push({ p, I, b: I.solid.bbox });
    const nm = S => '#' + S.p.id + ' ' + S.p.name + (S.p.instances.length > 1 ? ' (' + (S.I.index + 1) + ')' : '');
    // drawers run out on their slides past the case and the drawers around them
    let ran = 0;
    for (const o of drawerOpenings(plan, items)) {
      const others = items.filter(S => !o.mine.includes(S));
      const h = pathBlock(o.mine, others, 1, -1, o.run);
      if (h) err('drawer-path', (o.d.name || 'A drawer') + ': ' + nm(h.into) + ' hits ' + nm(h.by) + (h.at < 1 / 64 ? ' as soon as the drawer starts to open' : ' after ' + fmt(h.at, { denom: 64 })) + ', short of the ' + fmt(o.run) + ' the slides run out. Move or trim one of them so the drawer opens all the way.', [h.into.p.id, h.by.p.id]);
      else ran++;
    }
    if (ran) pass('drawer-path', ran + ' drawer' + (ran > 1 ? 's open' : ' opens') + ' all the way on ' + (ran > 1 ? 'their' : 'its') + ' slides without touching the case or the drawers around ' + (ran > 1 ? 'them' : 'it') + '.');
  }
  // ---- Measuring: answers to a reviewer's questions about the model, in words ----
  // { part: '3' }                    where each copy sits, its cuts, its joints and what it touches
  // { between: ['3', '5'] }          gap or overlap along x, y and z, contact, joints, for each pair of copies
  // { at: [x, y, z] }                which parts hold that point, and which are within 1/2"
  // { slide: ['10', '22'], toward: '-y', copy: 1, distance: 18 }
  //                                  how far those parts, moving together, go that way before they hit
  //                                  wood, and what (a drawer opening, a part going into an assembly)
  function measure(M, plan, q) {
    const f = x => fmt(x, { denom: 64 }), box = b => '[' + b.min.map(v => f(v).replace('"', '')).join(', ') + '] to [' + b.max.map(v => f(v).replace('"', '')).join(', ') + ']';
    const items = [];
    for (const p of M.parts) if (p.shape && p.shape.length) for (const I of p.instances) if (I.solid && I.solid.bbox) items.push({ p, I, b: I.solid.bbox });
    const nm = S => '#' + S.p.id + ' ' + S.p.name + (S.p.instances.length > 1 ? ' (' + (S.I.index + 1) + ')' : '');
    const of = id => { const r = items.filter(S => String(S.p.id) === String(id)); if (!r.length) throw new Error('No modeled part #' + id + '.'); return r; };
    const jointsOf = (a, b) => (plan.joints || []).filter(j => { const ids = (j.parts || []).map(String); return ids.includes(String(a)) && (b == null || ids.includes(String(b))); });
    const jname = j => (j.id || '') + ' ' + (j.type || 'joint') + ' (' + (j.parts || []).map(x => '#' + x).join(', ') + ')';
    // per axis: the gap between them (positive), or minus the length they share (overlap)
    const sep = (A, B) => [0, 1, 2].map(k => Math.max(A.b.min[k] - B.b.max[k], B.b.min[k] - A.b.max[k]) > 0 ? Math.max(A.b.min[k] - B.b.max[k], B.b.min[k] - A.b.max[k]) : Math.max(A.b.min[k], B.b.min[k]) - Math.min(A.b.max[k], B.b.max[k]));
    const sepText = s => s.map((v, k) => AX[k] + ' ' + (v > 1e-4 ? f(v) + ' apart' : v < -1e-4 ? 'overlapping ' + f(-v) : 'flush')).join(', ');
    if (q.part != null) {
      const out = [];
      for (const S of of(q.part)) {
        const e = [0, 1, 2].map(k => S.b.max[k] - S.b.min[k]);
        out.push(nm(S) + ': ' + box(S.b) + ' (x by y by z: ' + e.map(f).join(' x ') + ')' + (S.I.rot ? ', turned ' + S.I.rot + '°' : '') + (S.I.mirror ? ', mirrored ' + S.I.mirror : ''));
        for (const c of S.I.cuts || []) out.push('  ' + (c.mortise ? 'mortise for #' + c.tenon : c.tool ? c.tool + ' cut' : 'cut') + ' ' + box(c));
        for (const T of S.I.tenons || []) out.push('  tenon ' + box(T) + (T.through ? ', through' : ''));
        const near = items.filter(O => O !== S && sep(S, O).every(v => v <= 0.5)).map(O => { const a = contactArea(S.I.pre, O.I.pre); return '  ' + (a > 1e-4 ? 'touches ' : 'near ') + nm(O) + (a > 1e-4 ? ' (' + a.toFixed(2) + ' sq in)' : ': ' + sepText(sep(S, O))); });
        out.push(...near);
      }
      const js = jointsOf(q.part);
      out.push('Joints: ' + (js.length ? js.map(jname).join('; ') : 'none declared'));
      return out.join('\n');
    }
    if (q.between) {
      const [a, b] = q.between.map(String), out = [];
      for (const A of of(a)) for (const B of of(b)) {
        const s = sep(A, B), area = contactArea(A.I.pre, B.I.pre), ov = overlapVol(A.I.pre, B.I.pre);
        out.push(nm(A) + ' and ' + nm(B) + ': ' + sepText(s) + (area > 1e-4 ? '; touching over ' + area.toFixed(2) + ' sq in' : '') + (ov > 1e-5 ? '; sharing ' + ov.toFixed(3) + ' cu in (tenons included)' : '') + '; closest ' + f(Math.hypot(...s.map(v => Math.max(v, 0)))));
      }
      const js = jointsOf(a, b);
      out.push('Joints between them: ' + (js.length ? js.map(jname).join('; ') : 'none declared'));
      return out.join('\n');
    }
    if (q.at) {
      const pt = q.at.map(parseLen), out = [];
      const inBox = (c, d) => c.min.every((v, k) => pt[k] >= v - d && pt[k] <= c.max[k] + d);
      for (const S of items) {
        if (!inBox(S.b, 0.5)) continue;
        const inside = (S.I.solid.cells || []).some(c => inBox(c, 1e-6));
        out.push((inside ? 'inside ' : 'within 1/2" of ') + nm(S));
      }
      return out.length ? out.join('\n') : 'No wood within 1/2" of that point.';
    }
    if (q.slide != null) {
      const m = /^([+-])([xyz])$/.exec(String(q.toward || ''));
      if (!m) throw new Error('toward must be +x, -x, +y, -y, +z or -z.');
      const ax = 'xyz'.indexOf(m[2]), sg = m[1] === '-' ? -1 : 1, limit = q.distance != null ? parseLen(q.distance) : 120;
      // parts named together move as one (a drawer: its box and front); copy picks one copy of each
      const ids = [].concat(q.slide).map(String);
      const moving = ids.flatMap(of).filter(S => q.copy == null || S.I.index === Number(q.copy) - 1);
      const rest = items.filter(S => !moving.includes(S) && !S.p.isHardware), out = [];
      const what = moving.length === 1 ? nm(moving[0]) : ids.map(id => '#' + id).join(', ') + (q.copy != null ? ' (copy ' + q.copy + ')' : '') + ' together';
      const hit = pathBlock(moving, rest, ax, sg, limit);
      if (!hit) out.push(what + ' move' + (moving.length === 1 ? 's ' : ' ') + f(limit) + ' toward ' + q.toward + ' without hitting wood.');
      else {
        let lo = 0, hi = limit;
        for (let i = 0; i < 20; i++) { const mid = (lo + hi) / 2; if (pathBlock(moving, rest, ax, sg, mid)) hi = mid; else lo = mid; }
        const h = pathBlock(moving, rest, ax, sg, hi + 1 / 64);
        out.push(what + ' move' + (moving.length === 1 ? 's ' : ' ') + f(lo) + ' toward ' + q.toward + ', then ' + nm(h.into) + ' hits ' + nm(h.by) + '.');
      }
      return out.join('\n');
    }
    throw new Error('Ask for one of: part, between, at, slide.');
  }
  function localAxisOf(p, len) {
    const b = p.localSolid.bbox; if (!b) return -1;
    let best = -1, bd = Infinity;
    for (let a = 0; a < 3; a++) { const d = Math.abs(b.max[a] - b.min[a] - len); if (d < bd) { bd = d; best = a; } }
    return best;
  }

  // depth of a cut into the part: along the axes where it opens through exactly one face, the shortest
  function cutDepth(p, c) {
    const b = p.localSolid.bbox || p.local.adds[0]; if (!b) return null;
    let d = null;
    for (let a = 0; a < 3; a++) {
      const lo = c.min[a] <= b.min[a] + EPS, hi = c.max[a] >= b.max[a] - EPS;
      if (lo === hi) continue;
      const v = lo ? Math.min(c.max[a], b.max[a]) - b.min[a] : b.max[a] - Math.max(c.min[a], b.min[a]);
      d = d == null ? v : Math.min(d, v);
    }
    return d;
  }
  // tools a cut can name, with how deep each one cuts in one setup (override in meta.tools)
  const TOOLS = { 'dado': 2.5, 'tablesaw': 3, 'router': 1.5, 'router table': 1.5, 'mortiser': 4, 'bandsaw': Infinity, 'chisel': Infinity, 'handsaw': Infinity };

  // ---------- bores and fasteners ----------
  // plan.bores: [{ id, joint, kind: 'bolt'|'screw'|'cross-dowel'|'hole'|'peg', at, dir, d, depth, len,
  //   counterbore: {d, depth}, washer, nut, bit, access, through, copies: [{at, dir}] }]
  // `at` is the entry point on the surface, `dir` the drilling direction ('-z' or [0, 0, -1]).
  const DIRS = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] };
  function dirVec(d) {
    const v = typeof d === 'string' ? DIRS[d] : d;
    if (!v || v.filter(x => Math.abs(x) > EPS).length !== 1) throw new Error('Bore dir must be one of +x -x +y -y +z -z, got ' + JSON.stringify(d));
    return v.map(x => Math.sign(x));
  }
  function expandBores(plan) {
    const out = [];
    for (const b of plan.bores || []) {
      const copies = b.copies && b.copies.length ? b.copies : [{}];
      copies.forEach((c, i) => out.push(Object.assign({}, b, c, { copy: i, key: b.id + (copies.length > 1 ? '.' + (i + 1) : ''), at: num3(c.at || b.at), v: dirVec(c.dir || b.dir) })));
    }
    return out;
  }
  // which part copy holds point q (inside a box, not inside a cut)
  function holder(M, q) {
    for (const p of M.parts) {
      if (!p.shape || !p.shape.length) continue;
      for (const I of p.instances) {
        if (!I.bbox || !(q[0] > I.bbox.min[0] - EPS && q[0] < I.bbox.max[0] + EPS && q[1] > I.bbox.min[1] - EPS && q[1] < I.bbox.max[1] + EPS && q[2] > I.bbox.min[2] - EPS && q[2] < I.bbox.max[2] + EPS)) continue;
        if (I.adds.some(a => inside(q, a)) && !I.cuts.some(c => inside(q, c)) && !shapedAway(I.shp, q, I.tenons)) return { p, I };
      }
    }
    return null;
  }
  const along = (o, v, s) => [o[0] + v[0] * s, o[1] + v[1] * s, o[2] + v[2] * s];
  const perp = v => { const a = v.findIndex(x => x); return [0, 1, 2].filter(i => i !== a).flatMap(i => [-1, 1].map(sg => { const u = [0, 0, 0]; u[i] = sg; return u; })); };
  function boreChecks(M, plan, cfg, err0, warn0, pass) {
    const list = expandBores(plan);
    if (!list.length) return;
    // a problem repeated on many copies of one bore is reported once, with the count
    const seen = {}, order = [];
    let cur = null;
    const note = lvl => (code, msg, parts) => {
      const k = lvl + '|' + (cur ? cur.id : '') + '|' + code;
      if (!seen[k]) { seen[k] = { lvl, code, msg, parts: (parts || []).slice(), n: 0 }; order.push(k); }
      const s = seen[k]; s.n++;
      for (const q of parts || []) if (!s.parts.includes(q)) s.parts.push(q);
    };
    const err = note('err'), warn = note('warn');
    const step = 1 / 16, minWall = parseLen(cfg.bore_wall != null ? cfg.bore_wall : 1 / 8);
    const tools = Object.assign({}, TOOLS, (plan.meta && plan.meta.tools) || {});
    const tag = b => 'Bore ' + b.key + ' (' + (b.label || b.kind) + (b.joint ? ', ' + b.joint : '') + ')';
    let bad = 0;
    const path = {};
    for (const b of list) {
      cur = b;
      const d = parseLen(b.d), depth = parseLen(b.depth != null ? b.depth : b.len), r = d / 2;
      if (!(depth > 0)) { err('bore-depth', tag(b) + ' has no depth or len.'); bad++; continue; }
      // walk the bore and note which part holds each 1/16"
      const segs = [];
      for (let s = step / 2; s < depth; s += step) {
        const h = holder(M, along(b.at, b.v, s));
        const k = h ? h.I.key : null, last = segs[segs.length - 1];
        if (last && last.k === k) last.to = s + step / 2; else segs.push({ k, h, from: s - step / 2, to: s + step / 2 });
      }
      path[b.key] = segs;
      if (!segs[0].h) { err('bore-entry', tag(b) + ' starts in open air; `at` should be on the surface of the part it is drilled into.'); bad++; continue; }
      const wood = segs.filter(x => x.h);
      const air = segs.filter((x, i) => !x.h && i > 0);
      for (const a of air) {
        const end = a === segs[segs.length - 1];
        if (end && b.through) continue;
        if (a.to - a.from > 1 / 8 + EPS || end) { warn(end ? 'bore-exits' : 'bore-air', tag(b) + (end ? ' breaks out into open air ' + fmt(a.from) + ' from its entry.' : ' crosses ' + fmt(a.to - a.from) + ' of open air ' + fmt(a.from) + ' from its entry.'), wood.map(x => x.h.p.id)); bad++; }
      }
      // the entry must be reachable once the parts around it are assembled
      const access = b.access != null ? parseLen(b.access) : 1;
      const rr = Math.max(r, b.counterbore ? parseLen(b.counterbore.d) / 2 : 0);
      for (let s = step / 2; s < access; s += step) {
        const o = along(b.at, b.v, -s);
        const hit = [o].concat(perp(b.v).map(u => along(o, u, rr * 0.95))).map(q => holder(M, q)).find(Boolean);
        if (hit) { err('bore-blocked', tag(b) + ' is covered by #' + hit.p.id + ' ' + hit.p.name + ' ' + fmt(s) + ' outside its entry. The hole cannot be drilled, or the fastener fitted, once the parts are together.', [segs[0].h.p.id, hit.p.id]); bad++; break; }
      }
      // walls around the bore stay in the part
      for (const sg of wood) {
        let broke = false;
        for (let s = sg.from + step / 2; s < sg.to && !broke; s += step) {
          const o = along(b.at, b.v, s);
          for (const u of perp(b.v)) { const h = holder(M, along(o, u, r + minWall)); if (!h || h.I.key !== sg.k) { warn('bore-wall', tag(b) + ' leaves less than ' + fmt(minWall) + ' of wall in #' + sg.h.p.id + ' ' + sg.h.p.name + ' ' + fmt(s) + ' from its entry.', [sg.h.p.id]); bad++; broke = true; break; } }
        }
      }
      const bit = b.bit != null ? parseLen(b.bit) : (tools.drill != null ? parseLen(tools.drill) : null);
      if (bit != null && depth > bit + EPS) { warn('bit-reach', tag(b) + ' is ' + fmt(depth) + ' deep; the bit reaches ' + fmt(bit) + '. List a long-series bit.'); bad++; }
      if (b.counterbore && b.washer != null && parseLen(b.counterbore.d) < parseLen(b.washer) + 1 / 8 - EPS) { warn('counterbore', tag(b) + ': a ' + fmt(parseLen(b.counterbore.d)) + ' counterbore will not take a ' + fmt(parseLen(b.washer)) + ' washer and a socket (needs ' + fmt(parseLen(b.washer) + 1 / 8) + ').'); bad++; }
      if (b.kind === 'screw') {
        const len = parseLen(b.len), t1 = segs[0].to - segs[0].from;
        const woodLen = wood.reduce((v, x) => v + x.to - x.from, 0);
        if (len > woodLen + step) { err('fastener-exits', tag(b) + ': the ' + fmt(len) + ' screw has only ' + fmt(woodLen) + ' of wood; the tip comes through.', [segs[0].h.p.id]); bad++; }
        else if (!b.hardware && (len / t1 < 2 - 0.01 || len / t1 > 3.25)) { warn('screw-length', tag(b) + ': a ' + fmt(len) + ' screw through ' + fmt(t1) + ' of #' + segs[0].h.p.id + ' ' + segs[0].h.p.name + ' is ' + (len / t1).toFixed(1) + '× the part. Aim for 2× to 3×.', [segs[0].h.p.id]); bad++; }
      }
      if (b.kind === 'bolt' && b.len != null) {
        const seat = b.counterbore ? parseLen(b.counterbore.depth) : 0, tip = seat + parseLen(b.len);
        if (tip > depth + 1 / 32) { err('bore-shallow', tag(b) + ': the bolt reaches ' + fmt(tip) + ' from the entry but the hole is ' + fmt(depth) + ' deep.'); bad++; }
        if (b.nut) {
          const nuts = list.filter(n => n.id === b.nut);
          if (!nuts.length) { err('bore-ref', tag(b) + ' names nut ' + b.nut + ', which is not in plan.bores.'); bad++; continue; }
          // nearest nut copy: distance between the bolt axis and the nut axis
          let best = null;
          for (const n of nuts) {
            const a = b.v.findIndex(x => x), na = n.v.findIndex(x => x);
            const off = [0, 1, 2].filter(i => i !== a && i !== na).map(i => Math.abs(n.at[i] - b.at[i]));
            const miss = Math.hypot(...off);
            const sCenter = (n.at[a] - b.at[a]) * b.v[a];
            const nDepth = (b.at[na] - n.at[na]) * n.v[na];
            const nr = parseLen(n.d) / 2, nd = parseLen(n.depth);
            // how far the bolt axis is from lying inside this nut's hole
            const out = Math.max(0, miss - nr) + Math.max(0, -nDepth, nDepth - nd) + Math.max(0, -sCenter, sCenter - depth);
            if (!best || out < best.out - EPS) best = { n, miss, sCenter, nDepth, nr, nd, out };
          }
          if (best.out > EPS) { err('bolt-misses-nut', tag(b) + ' does not pass through its nut hole; the nearest, ' + best.n.key + ', ' + (best.miss > best.nr ? 'is ' + fmt(best.miss) + ' off the bolt line.' : best.nDepth > best.nd ? 'stops ' + fmt(best.nDepth - best.nd) + ' short of the bolt.' : 'is beyond the bolt hole.')); bad++; }
          else if (tip < best.sCenter + best.nr - EPS) { err('bolt-short', tag(b) + ': the bolt ends ' + fmt(best.sCenter + best.nr - tip) + ' short of the far side of nut ' + best.n.key + '. It needs to reach ' + fmt(best.sCenter + best.nr) + ' from the entry; it reaches ' + fmt(tip) + '.'); bad++; }
        }
      }
    }
    // two holes that meet: screws driven from opposite faces of a divider, a peg through a bolt
    cur = null;
    const span = b => {
      const a = b.v.findIndex(x => x), d = parseLen(b.depth != null ? b.depth : b.len);
      const rr = Math.max(parseLen(b.d), b.counterbore ? parseLen(b.counterbore.d) : 0) / 2;
      const end = along(b.at, b.v, d), min = [], max = [];
      for (let i = 0; i < 3; i++) { min[i] = Math.min(b.at[i], end[i]) - (i === a ? 0 : rr); max[i] = Math.max(b.at[i], end[i]) + (i === a ? 0 : rr); }
      return { min, max };
    };
    const spans = list.map(span), crossed = {};
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const A = list[i], Bb = list[j];
      if (A.nut === Bb.id || Bb.nut === A.id || (A.cross || []).includes(Bb.id) || (Bb.cross || []).includes(A.id)) continue;
      if (A.id === Bb.id && A.copy === Bb.copy) continue;
      const ov = inter(spans[i], spans[j]);
      if (!ov) continue;
      const k = [A.id, Bb.id].sort().join('|');
      crossed[k] = crossed[k] || { a: A, b: Bb, n: 0 };
      crossed[k].n++;
    }
    for (const k of Object.keys(crossed)) {
      const { a, b: c, n } = crossed[k];
      err0('bore-cross', tag(a) + ' runs into ' + tag(c) + (n > 1 ? ' at ' + n + ' places' : '') + '. Move one of them, or list the other in `cross` if they are meant to meet.', []);
      bad++;
    }
    for (const k of order) {
      const s = seen[k];
      (s.lvl === 'err' ? err0 : warn0)(s.code, s.msg + (s.n > 1 ? ' (and ' + (s.n - 1) + ' more cop' + (s.n > 2 ? 'ies' : 'y') + ' of this bore)' : ''), s.parts);
    }
    M.borePaths = path;
    if (!bad) pass('bores', list.length + ' bores: entries clear once assembled, walls intact, fasteners the right length, bolts reach their nuts.');
  }

  // ---------- lumber, board feet, cutting layouts ----------
  // rough lumber in quarters that mills to t (needs about 1/4" to flatten and plane)
  function nominal(t) {
    const q = [4, 5, 6, 8, 10, 12, 16].find(n => n / 4 >= t + 0.24);
    return q ? q + '/4' : 'glue-up';
  }
  const layerT = p => p.glueup ? p.t / p.glueup : (p.stock_t ? parseLen(p.stock_t) : p.t);
  function lumberStats(M) {
    const byT = {};
    for (const p of M.parts) {
      if (p.isHardware || p.t == null || p.stock === 'sheet') continue;
      const t = layerT(p), k = t.toFixed(4) + '|' + (p.material || '');
      const bf = p.t * p.w * p.l * p.qty / 144;
      byT[k] = byT[k] || { t, material: p.material || '', bf: 0, parts: [] };
      byT[k].bf += bf; byT[k].parts.push(p.id);
    }
    return Object.values(byT).sort((a, b) => a.t - b.t || (a.material > b.material ? 1 : -1));
  }
  // Shelf packing, grain along stock length. pieces: [{id, w, l, label}], stock {w, l, kerf}
  function pack(pieces, stock) {
    const kerf = stock.kerf != null ? stock.kerf : 0.125;
    const sorted = pieces.slice().sort((a, b) => b.w - a.w || b.l - a.l);
    const boards = [];
    const fail = [];
    for (const pc of sorted) {
      if (pc.w > stock.w + EPS || pc.l > stock.l + EPS) { fail.push(pc); continue; }
      let placed = false;
      for (const bd of boards) {
        for (const sh of bd.shelves) {
          if (pc.w <= sh.h + EPS && sh.used + pc.l <= stock.l + EPS) { bd.items.push({ pc, x: sh.used, y: sh.y }); sh.used += pc.l + kerf; placed = true; break; }
        }
        if (placed) break;
        const top = bd.shelves.length ? bd.shelves[bd.shelves.length - 1].y + bd.shelves[bd.shelves.length - 1].h + kerf : 0;
        if (top + pc.w <= stock.w + EPS) { bd.shelves.push({ y: top, h: pc.w, used: pc.l + kerf }); bd.items.push({ pc, x: 0, y: top }); placed = true; break; }
      }
      if (!placed) { boards.push({ shelves: [{ y: 0, h: pc.w, used: pc.l + kerf }], items: [{ pc, x: 0, y: 0 }] }); }
    }
    return { boards, fail, stock };
  }
  // Solid wood is laid out the way a builder breaks down a board: parts are grouped by the rough
  // stock they come from (4/4, 5/4, 8/4 …), not by finished thickness, and the planer takes each part
  // to size. Parts of different widths share a board: it is ripped into strips, each strip crosscut,
  // and a strip ripped again where a narrower part fits beside a wider one (guillotine nesting).
  // Hardwood is sold rough in random widths and lengths by the board foot, so each group is drawn
  // on the board width and length that waste least; softwood (or stock.buy: 'dimensional') is
  // sold by count in 1x4 … 1x12 at 8', 10' or 12'. Parts wider than the board are glued up from
  // strips nested with everything else.
  const RANDOM_W = [4.5, 5.5, 6.5, 7.5, 8.5, 9.5, 10.5], DIM_WIDTHS = [3.5, 5.5, 7.25, 9.25, 11.25], DIM_LENGTHS = [96, 120, 144];
  const ceilFt = l => Math.ceil(l / 12 - 1e-9) * 12;
  // guillotine nest on boards W wide and up to Lmax long; a part longer than Lmax gets its own board
  function nest(pieces, W, Lmax, kerf) {
    const sorted = pieces.slice().sort((a, b) => b.w - a.w || b.l - a.l);
    const boards = [];
    const open = (L) => { const root = {}; const bd = { w: W, cap: L, free: [{ x: 0, y: 0, l: L, h: W, node: root }], items: [], root }; boards.push(bd); return bd; };
    for (const pc of sorted) {
      let best = null;
      if (pc.l <= Lmax + EPS) for (const bd of boards) for (const fr of bd.free) {
        if (pc.w <= fr.h + EPS && pc.l <= fr.l + EPS) { const s = (fr.h - pc.w) * 1000 + (fr.l - pc.l) / 1000; if (!best || s < best.s) best = { bd, fr, s }; }
      }
      if (!best) { const bd = open(Math.max(Lmax, ceilFt(pc.l))); best = { bd, fr: bd.free[0] }; }
      const { bd, fr } = best, n = fr.node;
      bd.items.push({ pc, x: fr.x, y: fr.y }); bd.free.splice(bd.free.indexOf(fr), 1);
      const rl = fr.l - pc.l - kerf, rh = fr.h - pc.w - kerf;
      // rip the strip this part sits in off the rest, then crosscut the part off the strip
      // a sliver under 3/4" wide or 1" long is taken off when the part is milled to size, not sawn
      if (rh > 0.75) n.rip = { kind: 'rip', x1: fr.x, x2: fr.x + fr.l, y1: fr.y + pc.w, y2: fr.y + pc.w };
      if (rl > 1) n.cross = { kind: 'cross', x1: fr.x + pc.l, x2: fr.x + pc.l, y1: fr.y, y2: fr.y + pc.w };
      if (rl > 0.5) { n.strip = {}; bd.free.push({ x: fr.x + pc.l + kerf, y: fr.y, l: rl, h: pc.w, node: n.strip }); }
      if (rh > 0.5) { n.below = {}; bd.free.push({ x: fr.x, y: fr.y + pc.w + kerf, l: fr.l, h: rh, node: n.below }); }
    }
    for (const bd of boards) {
      const end = Math.max(...bd.items.map(it => it.x + it.pc.l));
      bd.l = Math.min(bd.cap, ceilFt(end + 2));
      const cuts = [];
      (function walk(n) { if (!n) return; if (n.rip) cuts.push(n.rip); if (n.cross) cuts.push(n.cross); walk(n.strip); walk(n.below); })(bd.root);
      bd.cuts = cuts.filter(c => c.kind === 'rip' || c.x1 < bd.l - kerf - EPS).map(c => c.kind === 'rip' ? Object.assign({}, c, { x2: Math.min(c.x2, bd.l) }) : c);
      bd.cuts.forEach((c, i) => { c.n = i + 1; });
      delete bd.free; delete bd.root; delete bd.cap;
    }
    return boards;
  }
  // parts wider than W become strips to edge-glue: each strip its share of the finished width plus the allowance
  function withStrips(pieces, W) {
    const out = [];
    for (const pc of pieces) {
      if (pc.w <= W + EPS) { out.push(pc); continue; }
      const n = Math.ceil(pc.fw / (W - pc.aw) - 1e-9), sw = pc.fw / n + pc.aw;
      for (let k = 0; k < n; k++) out.push(Object.assign({}, pc, { w: sw, strip: (k + 1) + '/' + n, net: pc.net / n }));
    }
    return out;
  }
  function boardLayout(g, st) {
    const kerf = parseLen(st.kerf != null ? st.kerf : 0.125), Lmax = parseLen(st.l || 96);
    const fixed = st.fixedW != null;
    const widths = fixed ? [st.fixedW] : g.sold === 'count' ? DIM_WIDTHS : (st.widths || RANDOM_W).map(parseLen);
    const lengths = g.sold === 'count' ? (st.l ? [Lmax] : DIM_LENGTHS) : [...new Set([Lmax, 72, 48].filter(L => L <= Lmax))];
    let best = null;
    for (const W of widths) for (const L of lengths) {
      const pcs = withStrips(g.pieces, W), boards = nest(pcs, W, L, kerf);
      if (g.sold === 'count') boards.forEach(bd => { bd.l = Math.max(L, ceilFt(bd.l)); });
      const area = boards.reduce((s, bd) => s + bd.w * bd.l, 0);
      if (!best || area < best.area - 1e-6 || (Math.abs(area - best.area) < 1e-6 && boards.length < best.boards.length)) best = { W, L, area, boards, pcs };
    }
    return Object.assign(g, { stock: { w: best.W, l: best.L, kerf }, boards: best.boards, strips: best.pcs.filter(p => p.strip), fail: [], bf: best.area * g.t / 144 });
  }
  function layouts(M, plan) {
    const S = plan.stock || {};
    const st = Object.assign({ sheet: { w: 48, l: 96, kerf: 0.125 }, board: { kerf: 0.125 } }, S);
    const dimensionalAll = S.buy === 'dimensional', millMax = S.mill_max != null ? parseLen(S.mill_max) : 0.375;
    const sheetGroups = {}, boardGroups = {};
    for (const p of M.parts) {
      if (p.isHardware || p.t == null) continue;
      const blank = p.blank || {}, t = layerT(p), layers = p.glueup || 1;
      if (p.stock === 'sheet') {
        const key = t.toFixed(4) + '|' + (p.material || '');
        const g = sheetGroups[key] = sheetGroups[key] || { kind: 'sheet', t, material: p.material || '', pieces: [] };
        const aw = parseLen(blank.w_extra || 0), al = parseLen(blank.l_extra || 0);
        for (let q = 0; q < p.qty * layers; q++) g.pieces.push({ id: p.id, w: p.w + aw, l: p.l + al, label: p.id, grain: hasGrain(p) });
        continue;
      }
      const aw = parseLen(blank.w_extra || 0.25), al = parseLen(blank.l_extra || 1);
      const sold = dimensionalAll || SOFT.test(p.material || '') ? 'count' : 'bf';
      // what it is cut from: stock_t, else the quarter that mills to it (by count: the finished size itself)
      const q = p.stock_t ? parseLen(p.stock_t) : sold === 'count' ? t : nominalT(t);
      const key = sold + '|' + q.toFixed(4) + '|' + (p.material || '');
      const g = boardGroups[key] = boardGroups[key] || { kind: 'board', sold, t: q, material: p.material || '', pieces: [], pinned: !!p.stock_t };
      for (let n = 0; n < p.qty * layers; n++) g.pieces.push({ id: p.id, w: p.w + aw, l: p.l + al, fw: p.w, aw, label: p.id, grain: hasGrain(p), ft: t, net: t * p.w * p.l / 144 });
    }
    const sizeFor = g => {
      const b = Object.assign({}, st.board, (st.boards || {})[fmt(g.ft != null ? g.ft : g.t, { unit: false })] || {});
      const per = (st.boards || {})[fmt(g.t, { unit: false })] || g.pieces.map(p => (st.boards || {})[fmt(p.ft, { unit: false })]).find(Boolean);
      // a board width pinned for this thickness, or by stock.buy 'dimensional' with board.w, is used as given
      if (per && per.w != null) b.fixedW = parseLen(per.w); else if (g.sold === 'count' && st.board.w != null) b.fixedW = parseLen(st.board.w);
      if (per && per.l != null) b.l = per.l;
      return b;
    };
    let groups = Object.values(boardGroups).map(g => boardLayout(g, sizeFor(g)));
    // a small group planed from thicker stock already on the list, when that takes off no more than
    // stock.mill_max (default 3/8") beyond the usual milling and the lumber bought goes down
    for (let again = true; again;) {
      again = false; let best = null;
      for (const A of groups) for (const B of groups) {
        if (A === B || A.sold !== 'bf' || B.sold !== 'bf' || A.material !== B.material || A.pinned || B.t <= A.t || B.t - A.t > millMax + EPS) continue;
        const merged = boardLayout({ kind: 'board', sold: 'bf', t: B.t, material: B.material, pieces: B.pieces.concat(A.pieces), pinned: B.pinned }, sizeFor(B));
        const gain = A.bf + B.bf - merged.bf;
        if (gain > 0.05 && (!best || gain > best.gain)) best = { A, B, merged, gain };
      }
      if (best) { groups = groups.filter(g => g !== best.A && g !== best.B).concat(best.merged); again = true; }
    }
    groups.forEach(g => { g.finished = [...new Set(g.pieces.map(p => p.ft))].sort((a, b) => b - a); g.net = g.pieces.reduce((s, p) => s + p.net, 0); g.yield = g.bf ? g.net / g.bf : 0; });
    const sheets = Object.values(sheetGroups).map(g => {
      const s = Object.assign({}, st.sheet, (st.sheets || {})[g.material] || {});
      const res = pack(g.pieces, { w: parseLen(s.w), l: parseLen(s.l), kerf: parseLen(s.kerf) });
      res.boards.forEach(bd => { bd.w = res.stock.w; bd.l = res.stock.l; bd.cuts = cutOrder(bd, res.stock); });
      return Object.assign(g, res);
    });
    return sheets.sort((a, b) => a.t - b.t).concat(groups.sort((a, b) => a.t - b.t || (a.material > b.material ? 1 : -1)));
  }
  // MDF, hardboard, melamine and particleboard have no grain; a part can also say grain: false
  const hasGrain = p => p.grain === false ? false : !/\b(mdf|hdf|hardboard|melamine|particle ?board|masonite)\b/i.test(p.material || '');
  // Breakdown order for a packed sheet, the way it is cut on a table or track saw: rip the sheet into
  // its strips first (cut 1 is the "first cut"), then crosscut each strip, then trim any part narrower
  // than its strip. Coordinates as drawn: x along the sheet length, y across it.
  function cutOrder(bd, stock) {
    const E = 1e-6, kerf = stock.kerf != null ? stock.kerf : 0.125, cuts = [];
    const sh = bd.shelves.slice().sort((a, b) => a.y - b.y);
    for (const s of sh) if (s.y + s.h < stock.w - kerf - E) cuts.push({ kind: 'rip', x1: 0, y1: s.y + s.h, x2: stock.l, y2: s.y + s.h });
    for (const s of sh) {
      const its = bd.items.filter(it => Math.abs(it.y - s.y) < E).sort((a, b) => a.x - b.x);
      for (const it of its) if (it.x + it.pc.l < stock.l - kerf - E) cuts.push({ kind: 'cross', x1: it.x + it.pc.l, y1: s.y, x2: it.x + it.pc.l, y2: Math.min(stock.w, s.y + s.h) });
      for (const it of its) if (it.pc.w < s.h - E) cuts.push({ kind: 'trim', x1: it.x, y1: it.y + it.pc.w, x2: it.x + it.pc.l, y2: it.y + it.pc.w });
    }
    cuts.forEach((c, i) => { c.n = i + 1; });
    return cuts;
  }

  // ---------- shop paperwork: cut list, buy list, tools, story sticks ----------
  // The shop cut list, sorted the way Woodsmith lays out a cutting diagram: by stock (solid, then
  // sheet), the rough stock each part is cut from, then widest to narrowest, then longest to shortest.
  // Rough sizes add the milling allowance used by the cutting diagrams. Given the plan, a part
  // planed from thicker stock (see layouts) shows that stock as its rough thickness.
  function cutList(M, plan) {
    const from = {};
    if (plan) for (const g of layouts(M, plan)) if (g.kind === 'board') for (const pc of g.pieces) from[pc.id] = g.t;
    const rows = [];
    for (const p of M.parts) {
      if (p.isHardware || p.t == null) continue;
      const sheet = p.stock === 'sheet', b = p.blank || {};
      const aw = parseLen(b.w_extra || (sheet ? 0 : 0.25)), al = parseLen(b.l_extra || (sheet ? 0 : 1));
      const t = layerT(p);
      const rt = sheet ? p.t : from[p.id] != null ? from[p.id] : p.stock_t ? parseLen(p.stock_t) : nominalT(t);
      rows.push({ p, stock: sheet ? 'sheet' : 'solid', t, rough: { t: rt, w: p.w + aw, l: p.l + al }, layers: p.glueup || 1, grain: hasGrain(p) });
    }
    return rows.sort((a, b) => (a.stock === b.stock ? 0 : a.stock === 'solid' ? -1 : 1) || b.rough.t - a.rough.t || ((a.p.material || '') > (b.p.material || '') ? 1 : (a.p.material || '') < (b.p.material || '') ? -1 : 0) || b.t - a.t || b.p.w - a.p.w || b.p.l - a.p.l);
  }
  const nominalT = t => { const n = nominal(t); return /\//.test(n) ? parseInt(n, 10) / 4 : t; };
  // dimensional lumber names for boards that match store sizes (1x8 = 3/4 x 7-1/4)
  const DIM_W = { 1.5: 2, 2.5: 3, 3.5: 4, 5.5: 6, 7.25: 8, 9.25: 10, 11.25: 12 }, DIM_T = { 0.75: '1', 1.5: '2', 3.5: '4' };
  function storeName(kind, t, w, l, material) {
    const ft = l / 12, len = (Math.abs(ft - Math.round(ft)) < 0.01 ? Math.round(ft) + "'" : fmt(l, { metric: false }));
    if (kind === 'sheet') return fmt(t) + ' ' + (material || 'plywood') + ', ' + fmt(w, { unit: false, metric: false }) + ' x ' + fmt(l, { unit: false, metric: false }) + ' sheet';
    const dt = DIM_T[+t.toFixed(3)], dw = DIM_W[+w.toFixed(3)];
    if (dt && dw) return dt + 'x' + dw + ' ' + (material || '') + ' @ ' + len;
    return nominal(t) + ' ' + (material || '') + ', ' + fmt(w, { metric: false }) + ' wide @ ' + len;
  }
  const SOFT = /\b(pine|fir|spruce|hemlock|spf|cedar|construction|stud|lumber|2x\d|1x\d)\b/i;
  const bfRound = v => Math.ceil(v * 2 - 1e-9) / 2;
  // What to buy, in store units, from the cutting diagrams. Sheets: whole sheets as drawn (exact).
  // Hardwood: board feet of each rough stock (what the diagrams draw, plus stock.spare, default 20%),
  // with the widest board and longest piece it needs. Softwood and dimensional: boards by count, the
  // spare rounded to the nearest board.
  function buyList(M, plan) {
    const spare = plan.stock && plan.stock.spare != null ? plan.stock.spare : 0.2;
    const by = new Map(), out = [];
    for (const g of layouts(M, plan)) {
      if (g.kind === 'sheet') {
        if (!g.boards.length) continue;
        const name = storeName('sheet', g.t, g.stock.w, g.stock.l, g.material);
        const r = by.get(name) || by.set(name, { kind: 'sheet', t: g.t, material: g.material, drawn: 0, name, parts: [] }).get(name);
        r.drawn += g.boards.length; r.parts = [...new Set(r.parts.concat(g.pieces.map(p => p.id)))];
        continue;
      }
      const glued = [...new Set((g.strips || []).map(p => p.id))];
      const parts = [...new Set(g.pieces.map(p => p.id))];
      if (g.sold === 'count') {
        const sizes = new Map();
        for (const bd of g.boards) { const name = storeName('board', g.t, bd.w, bd.l, g.material); sizes.set(name, (sizes.get(name) || 0) + 1); }
        for (const [name, n] of sizes) out.push({ kind: 'board', sold: 'count', t: g.t, material: g.material, name, drawn: n, buy: Math.max(n, Math.round(n * (1 + spare))), parts, glued: glued.length ? glued : undefined });
      } else {
        const widest = Math.max(...g.boards.map(bd => bd.w)), longest = Math.max(...g.pieces.map(p => p.l));
        const bf = bfRound(g.bf * (1 + spare));
        out.push({ kind: 'board', sold: 'bf', t: g.t, material: g.material, name: quarterName(g.t) + ' ' + g.material + ' (rough), boards at least ' + fmt(widest, { metric: false }) + ' wide; longest piece ' + fmt(longest, { metric: false }),
          drawn: g.boards.length, bf: g.bf, net: g.net, yield: g.yield, buy: bf, qty: fmtBF(bf), parts, glued: glued.length ? glued : undefined });
      }
    }
    return [...by.values()].map(r => Object.assign(r, { buy: r.drawn })).concat(out);
  }
  // a rough thickness by its quarter (1 → 4/4, 1.75 → 7/4); anything else as a size
  const quarterName = q => Math.abs(q * 4 - Math.round(q * 4)) < 1e-6 ? Math.round(q * 4) + '/4' : fmt(q);
  const fmtBF = v => (Math.round(v * 10) / 10) + ' bd ft';
  // Tools the plan needs, worked out from its joints, cuts, bores and stock, so the list never forgets one.
  const JOINT_TOOLS = {
    'mortise-tenon': ['Mortiser, or drill and chisels, for the mortises', 'Tenoning jig or dado stack for the tenons'],
    'stub-tenon': ['Router table or dado stack for the stub tenons'],
    castle: ['Bandsaw and chisels for the castle slots'], 'half-lap': ['Dado stack or bandsaw for the laps'],
    bridle: ['Bandsaw or tenoning jig for the bridle slots'], dado: ['Dado stack or router with a straight bit'],
    groove: ['Table saw or router for the grooves'], rabbet: ['Rabbeting bit or dado stack'], dovetail: ['Dovetail saw and chisels, or a dovetail jig'],
    dowel: ['Doweling jig'], 'pocket-screw': ['Pocket-hole jig'], buttons: ['Router or table saw for the button groove'], biscuit: ['Biscuit joiner'], domino: ['Domino joiner']
  };
  function toolsFor(M, plan) {
    const out = new Set();
    const parts = M.parts.filter(p => !p.isHardware);
    if (parts.some(p => p.stock === 'sheet')) out.add('Track saw or circular saw and a straightedge to break down sheets');
    if (parts.some(p => p.stock === 'solid')) { out.add('Jointer and planer, or buy stock surfaced four sides'); out.add('Table saw'); out.add('Miter saw or crosscut sled'); }
    if (parts.some(p => p.glueup)) out.add('Clamps for the glue-ups');
    for (const j of plan.joints || []) for (const t of JOINT_TOOLS[j.type] || []) out.add(t);
    // a cut tool joins the list unless a joint already named it (the castle joint's bandsaw)
    for (const p of M.parts) for (const c of p.local.cuts) { const n = c.tool && TOOL_NAMES[c.tool]; if (n && ![...out].some(t => t.toLowerCase().includes(n.toLowerCase()))) out.add(n); }
    const bores = expandBores(plan);
    if (bores.some(b => b.kind === 'screw')) out.add('Drill/driver and countersink');
    const big = [...new Set(bores.filter(b => b.counterbore).map(b => fmt(parseLen(b.counterbore.d))))];
    if (big.length) out.add('Forstner bit' + (big.length > 1 ? 's' : '') + ' (' + big.join(', ') + ') for counterbores');
    const long = bores.filter(b => parseLen(b.depth || b.len || 0) > 4).map(b => fmt(parseLen(b.d)));
    if (long.length) out.add('Long-series bit' + ([...new Set(long)].length > 1 ? 's' : '') + ' (' + [...new Set(long)].join(', ') + ')');
    if (bores.some(b => b.kind !== 'screw')) out.add('Drill press or doweling guide for square holes');
    return [...out];
  }
  // Screws, bolts, nuts and pegs the model draws, counted from the bores (copies, or the bore's qty when
  // its copies only sample the build), one line per size. The shopping list adds the ones the hardware
  // list doesn't already name at the same size, so the builder buys what the model uses even when no
  // one typed it in.
  const GAUGES = [[0.112, 4], [0.138, 6], [0.164, 8], [0.19, 10], [0.216, 12], [0.242, 14]];
  function gaugeOf(d) { const g = GAUGES.find(([gd]) => Math.abs(gd - d) < 0.006); return g ? g[1] : null; }
  // '#8 × 1-1/2" flat-head screws' → '#8|1.5'; '5/16" × 8" hex bolts' → '5/16|8'; null without a size
  function fastenerKey(text) {
    const t = String(text || '').replace(/″/g, '"');
    const len = t.match(/[×x]\s*(\d+(?:[- ]\d+\/\d+)?|\d+\/\d+|\d*\.\d+)\s*(?:"|in\b)/);
    const gauge = t.match(/#\s*(\d+)/), dia = t.match(/(\d+\/\d+|\d*\.\d+|\d+)\s*(?:"|in\b)?\s*(?:-\d+\s*)?[×x]/);
    if (!len) return null;
    const L = parseLen(len[1].replace(' ', '-'));
    if (gauge) return '#' + gauge[1] + '|' + L;
    return dia ? fmt(parseLen(dia[1])) + '|' + L : null;
  }
  function fastenerLines(plan) {
    const groups = new Map();
    for (const b of expandBores(plan)) {
      if (!['screw', 'bolt', 'peg', 'cross-dowel'].includes(b.kind)) continue;
      const d = parseLen(b.d), len = parseLen(b.len != null ? b.len : b.depth);
      const g = gaugeOf(d), key = b.kind === 'screw' && g ? '#' + g + '|' + len : fmt(d) + '|' + len;
      const label = b.label || b.kind;
      const sized = fmt(d) + ' × ' + fmt(len);
      const item = fastenerKey(label) ? label : b.kind === 'screw' && g ? '#' + g + ' × ' + fmt(len) + ' ' + label
        : label.includes(fmt(d)) ? label.replace(fmt(d), sized) : sized + ' ' + label;
      const line = groups.get(b.kind + key) || groups.set(b.kind + key, { item, key, kind: b.kind, qty: 0, sampled: 0, bores: [] }).get(b.kind + key);
      if (!line.bores.includes(b.id)) { line.bores.push(b.id); line.sampled += b.qty || 0; }
      if (!b.qty) line.qty++;
    }
    return [...groups.values()].map(l => ({ item: l.item, key: l.key, kind: l.kind, qty: l.qty + l.sampled, bores: l.bores }));
  }
  // The hardware the shopping list prints: the plan's own lines, then the fasteners it doesn't name.
  function shoppingHardware(plan) {
    const named = new Set((plan.hardware || []).map(h => fastenerKey(h && h.item)).filter(Boolean));
    const text = (plan.hardware || []).map(h => h && [h.item, h.note].join(' ')).join(' | ').toLowerCase();
    // a line that names the fastener by what it is ('barrel nuts', 'anti-tip kit with straps and screws') covers it too
    const words = l => l.item.toLowerCase().replace(/#\s*\d+|\d+(?:[-\/.]\d+)*\s*(?:"|in\b|mm\b)?|[×x]\s|-\d+/g, ' ')
      .split(/[^a-z]+/).filter(w => w.length >= 4 && !/^(screws?|bolts?|head|flat|wood|hole|dowels?|pegs?)$/.test(w));
    // pegs are cut from dowel rod of their diameter
    const rod = l => l.kind === 'peg' && /\b(dowel|peg)/.test(text) && text.includes(l.key.split('|')[0].toLowerCase());
    const covered = l => named.has(l.key) || rod(l) || words(l).some(w => text.includes(w.replace(/s$/, '')));
    const counted = fastenerLines(plan).filter(l => !covered(l)).map(l => ({ item: l.item, qty: l.qty, source: 'Hardware store', counted: true, bores: l.bores }));
    return (plan.hardware || []).concat(counted);
  }

  const TOOL_NAMES = { bandsaw: 'Bandsaw', router: 'Router', chisel: 'Chisels', mortiser: 'Hollow-chisel mortiser', jigsaw: 'Jigsaw', tablesaw: 'Table saw', dado: 'Dado stack' };
  // Story stick: every edge of the chosen parts along one axis, merged, measured from the stick's start.
  function storyMarks(M, st) {
    const ax = { x: 0, y: 1, z: 2 }[st.axis || 'z'];
    const want = st.parts ? new Set(st.parts.map(String)) : null;
    const marks = [];
    let lo = Infinity, hi = -Infinity;
    for (const p of M.parts) {
      if (want && !want.has(String(p.id))) continue;
      for (const I of p.instances) { const b = I.bbox; if (!b) continue; lo = Math.min(lo, b.min[ax]); hi = Math.max(hi, b.max[ax]); marks.push({ at: b.min[ax], id: p.id, end: 'min' }, { at: b.max[ax], id: p.id, end: 'max' }); }
    }
    const from = st.from != null ? parseLen(st.from) : (lo === Infinity ? 0 : lo), to = st.to != null ? parseLen(st.to) : hi;
    const merged = [];
    for (const m of marks.sort((a, b) => a.at - b.at)) {
      if (m.at < from - EPS || m.at > to + EPS) continue;
      const last = merged[merged.length - 1];
      if (last && Math.abs(last.at - m.at) < 1 / 64) { if (!last.ids.includes(m.id)) last.ids.push(m.id); continue; }
      merged.push({ at: m.at, ids: [m.id] });
    }
    for (const m of st.marks || []) merged.push({ at: parseLen(m.at), ids: [], label: m.label });
    merged.sort((a, b) => a.at - b.at);
    return { from, to, len: to - from, marks: merged.map(m => Object.assign(m, { d: m.at - from })) };
  }

  // ---------- movers: parts that open, declared so they can be checked ----------
  // The door, drawer and tip-over checks only open what plan.doors and plan.drawers name. A part
  // named like a door or drawer that no record covers is checked as if glued shut: no hinge, slide or
  // path check, and the ASTM F2057 tests never pull it open. Found by name, since the designer names
  // parts as the builder says them; `fixed: 'why'` on a part says it does not move (a false front).
  const MOVER_DOOR = /\bdoors?\b/i, MOVER_DRAWER = /\bdrawers?\b/i;
  const MOVER_LID = /\b(lids?|flaps?|fall[- ]?fronts?|drop[- ]?fronts?|drop[- ]?lea(f|ves))\b/i;
  // words that name a fixed or supporting part, not the moving one (drawer runners, door stops, a
  // face-frame drawer rail) or a part of a leaf that its panel already stands for
  const MOVER_FIXED = /\b(stops?|runners?|kickers?|guides?|webs?|dividers?|spacers?|supports?|blocking|cleats?|partitions?|false|dummy|mullions?|stiles?|rails?|frames?|openings?|dust|catch(es)?|hinges?|slides?|pulls?|knobs?|stays?|trim|edging|banding|pockets?|bins?)\b/i;
  const LID_STAY = /\b(lid|flap|fall[- ]?front|drop[- ]?front)\s*(stays?|supports?|hinges? with (a )?stay)|\b(stays?|torsion hinges?|soft[- ]?close lid|lid[- ]?support)\b/i;
  function moverChecks(M, plan, err, warn, pass) {
    const ids = v => [].concat(v == null ? [] : v).map(String), covered = new Set();
    for (const d of plan.doors || []) { const c = d.construction || {}; for (const v of [d.leaves, d.hinges, c.stiles, c.rails, c.panel]) ids(v).forEach(i => covered.add(i)); }
    for (const d of plan.drawers || []) for (const v of [d.box, d.slides, d.front && typeof d.front === 'object' ? d.front.part : d.front]) ids(v).forEach(i => covered.add(i));
    const hw = (plan.hardware || []).map(h => [h.item, h.note].join(' ')).join(' | ');
    let movers = 0, lids = 0;
    for (const p of M.parts) {
      if (p.isHardware || p.fixed || !p.instances.length) continue;
      const nm = String(p.name || ''), id = String(p.id);
      if (MOVER_FIXED.test(nm)) continue;
      if (MOVER_LID.test(nm)) {
        lids++;
        if (!LID_STAY.test(hw)) warn('lid-stay', '#' + id + ' ' + nm + ' opens on hinges, but nothing in the hardware list holds it open. Add a lid stay or lid support that holds it in any position (the CPSC asks this of toy and storage chests; a falling lid can trap a child), or set fixed: \'why\' on the part if it does not move.', [id]);
        continue;
      }
      const kind = MOVER_DOOR.test(nm) ? 'door' : MOVER_DRAWER.test(nm) ? 'drawer' : null;
      if (!kind) continue;
      movers++;
      if (covered.has(id)) continue;
      if (kind === 'door') err('undeclared-mover', '#' + id + ' ' + nm + ' looks like a door, but no plan.doors record names it, so its hinges, reveals and swing are not checked and the tip-over test never opens it. Add the opening to plan.doors with this part in leaves (doors.md), or set fixed: \'why\' on the part if it does not move.', [id]);
      else err('undeclared-mover', '#' + id + ' ' + nm + ' looks like part of a drawer, but no plan.drawers record names it, so its slides, clearances and path are not checked and the tip-over test never pulls it out. Add the opening to plan.drawers with this part in box or front (drawers.md), or set fixed: \'why\' on the part if it does not move.', [id]);
    }
    if (movers && !M.parts.some(p => !p.isHardware && !p.fixed && (MOVER_DOOR.test(p.name) || MOVER_DRAWER.test(p.name)) && !MOVER_FIXED.test(p.name) && !MOVER_LID.test(p.name) && !covered.has(String(p.id))))
      pass('movers', movers + ' part' + (movers > 1 ? 's' : '') + ' named as doors or drawers ' + (movers > 1 ? 'are' : 'is') + ' declared in plan.doors or plan.drawers, so every one is opened by the checks.');
    if (lids && LID_STAY.test(hw)) pass('lid-stay', 'The hardware list names a stay to hold the lid open.');
    // a door or drawer with no way to open it: name the pull, or the finger pull or push latch it uses
    const noPull = (list, code, what) => (list || []).forEach((d, i) => {
      if (d.pull) return;
      const nm = d.name || what + ' ' + (i + 1), why = d.waive && d.waive[code];
      const msg = nm + ': no pull is given, so the hardware list, the drilling and the pull-screw check leave it out. Add pull: { item, cc, screw, at }, or pull: { item: \'routed finger pull\' } or { item: \'push-to-open latch\' } if it has no hardware.';
      if (why) pass(code, msg + ' Accepted: ' + why); else warn(code, msg);
    });
    noPull(plan.doors, 'door-no-pull', 'Door');
    noPull(plan.drawers, 'drawer-no-pull', 'Drawer');
    return { movers, lids };
  }

  // ---------- drawers: slide catalogue, sizing and checks (references/drawers.md) ----------
  // Inches. side: clearance per side [min, max]; under: k = opening − inside width, side thickness
  // range, h = opening − max box height, below/above = room under and over the box, recess = bottom
  // underside above the side's bottom edge, len(NL) = box length, depth(NL) = min inside depth.
  const MM = 1 / 25.4, EVEN = (a, b) => { const o = []; for (let v = a; v <= b; v += 2) o.push(v); return o; };
  const SLIDES = {
    'accuride-3832': { kind: 'side', name: 'Accuride 3832 full-extension ball-bearing slide', clear: [0.5, 0.531], height: 1.8, minH: 1.875, lengths: EVEN(10, 28), load: '100 lb', maxW: L => L, setback: 0.125, screws: '#8 pan-head or 6 mm Euro', source: 'Accuride 3832EC technical sheet' },
    'kv-8400': { kind: 'side', name: 'Knape & Vogt 8400 full-extension ball-bearing slide', clear: [0.5, 0.53], height: 1.79, minH: 2, lengths: EVEN(8, 28), load: '100 lb', maxW: () => 24, setback: 0.125, screws: '#7 × 1/2" pan-head', source: 'Knape & Vogt 8400 spec sheet' },
    'accuride-3640': { kind: 'side', name: 'Accuride 3640 over-travel ball-bearing slide', clear: [0.89, 0.92], height: 2.09, minH: 2.75, lengths: EVEN(12, 28), load: '200 lb', setback: 0.125, screws: '#10 flat-head or 6 mm Euro', source: 'Accuride 3640-A quick reference' },
    'accuride-9301': { kind: 'side', name: 'Accuride 9301 heavy-duty slide', clear: [0.75, 0.781], height: 3, minH: 3.5, lengths: EVEN(10, 36).concat([40, 42, 44, 48, 60]), load: 'to 500 lb', setback: 0.125, screws: '1/4" or #10', source: 'Accuride 9301 data sheet' },
    'fulterer-fr5400': { kind: 'side', name: 'Fulterer FR5400 heavy-duty slide', clear: [0.77, 0.79], height: 3, minH: 4, lengths: EVEN(12, 60), load: '450 lb', setback: 0.125, screws: 'every cabinet-member hole', source: 'Fulterer FR5400 specifications' },
    'generic-half': { kind: 'side', name: '1/2" ball-bearing slide (Accuride 3832 class)', clear: [0.5, 0.531], height: 1.8, minH: 1.875, lengths: EVEN(10, 28), load: '75–100 lb', setback: 0.125, screws: '#8 pan-head', source: 'typical; check your slide\'s sheet' },
    'blum-tandem-563h': { kind: 'under', name: 'Blum Tandem plus Blumotion 563H', k: 42 * MM, side: [12 * MM, 16 * MM], h: 21 * MM, below: 14 * MM, above: 7 * MM, recess: 13 * MM, notch: [35 * MM, 13 * MM], lengths: [9, 12, 15, 18, 21], len: L => L, depth: L => L + 0.9375, minIn: 170 * MM, load: '100 lb', setback: 0.125, source: 'Blum 563H specifications' },
    'blum-tandem-563f': { kind: 'under', name: 'Blum Tandem 563F (3/4" sides)', k: 49 * MM, side: [0.5, 0.75], h: 20 * MM, below: 14 * MM, above: 6 * MM, recess: 13 * MM, notch: [35 * MM, 13 * MM], lengths: [9, 12, 15, 18, 21], len: L => L, depth: L => L + 0.9375, minIn: 170 * MM, load: '100 lb', setback: 0.125, source: 'Blum Tandem 563F, Woodworker Express' },
    'blum-movento-760h': { kind: 'under', name: 'Blum Movento 760H', k: 42 * MM, side: [0.5, 0.625], h: 21 * MM, below: 14 * MM, above: 7 * MM, recess: 12 * MM, notch: [35 * MM, 13 * MM], lengths: null, len: L => L - 10 * MM, depth: null, minIn: 170 * MM, setback: 0.125, source: 'Blum, Building a Movento drawer' },
    'kv-muv-plus': { kind: 'under', name: 'Knape & Vogt MuV+ undermount', k: 42 * MM, side: [0.5, 0.625], h: 0.8125, below: 0.5625, above: 0.25, recess: 0.5, notch: [1.375, 0.5], lengths: [9, 10, 12, 14, 15, 16, 18, 20, 21, 22], len: L => L, depth: L => L + 2, load: '75 lb', maxW: (L, H) => Math.min(L + 10, H > 10 ? 21 : H > 8 ? 24 : H > 6 ? 28 : Infinity), setback: 0.125, source: 'Knape & Vogt MuV+ spec sheet' },
    'kv-muv-plus-34': { kind: 'under', name: 'Knape & Vogt MuV+34 undermount (3/4" sides)', k: 50 * MM, side: [0.625, 0.75], h: 0.8125, below: 0.5625, above: 0.25, recess: 0.5, notch: [1.375, 0.5], lengths: [9, 10, 12, 14, 15, 16, 18, 20, 21, 22], len: L => L, depth: L => L + 2, load: '75 lb', maxW: (L, H) => Math.min(L + 10, H > 10 ? 21 : H > 8 ? 24 : H > 6 ? 28 : Infinity), setback: 0.125, source: 'Knape & Vogt MuV+ spec sheet' },
    'hettich-quadro-iw21': { kind: 'under', name: 'Hettich Quadro, installation width 21', k: 42 * MM, side: [0.5, 0.63], h: 20 * MM, below: 14 * MM, above: 6 * MM, recess: 0.5, notch: [35 * MM, 13 * MM], lengths: [9, 12, 15, 18, 21], len: L => L, depth: L => ({ 15: 16.75, 18: 19.75, 21: 22.75 })[L] || L + 1.75, minIn: 165 * MM, setback: 0.125, source: 'Hettich Quadro FAQ' },
    'hettich-quadro-iw25': { kind: 'under', name: 'Hettich Quadro, installation width 25', k: 50 * MM, side: [0.7, 0.75], h: 20 * MM, below: 14 * MM, above: 6 * MM, recess: 0.5, notch: [35 * MM, 13 * MM], lengths: [9, 12, 15, 18, 21], len: L => L, depth: L => ({ 15: 16.75, 18: 19.75, 21: 22.75 })[L] || L + 1.75, minIn: 165 * MM, setback: 0.125, source: 'Hettich Quadro FAQ' },
    'accuride-1029': { kind: 'center', name: 'Accuride 1029 centre-mount slide, 3/4 extension', play: [0.0625, 0.25], below: 0.25, lengths: EVEN(13, 27).concat([14, 16, 18, 20, 22, 24, 26]).sort((a, b) => a - b), load: '35 lb', setback: 0.125, source: 'Accuride 1029 data sheet' },
    'wood-runners': { kind: 'wood', name: 'Wood runners and kickers (fitted drawer)', play: [1 / 64, 1 / 16], source: 'Fine Woodworking, fitted drawers' }
  };
  // a drawer's slide: a catalogue key, or an object (optionally { like: key, ...overrides })
  function slideSpec(s) {
    if (typeof s === 'string') return SLIDES[s] ? Object.assign({ key: s }, SLIDES[s]) : null;
    if (s && typeof s === 'object') {
      const base = s.like && SLIDES[s.like] ? SLIDES[s.like] : {};
      const o = Object.assign({ key: s.like || 'custom' }, base, s);
      for (const k of ['clear', 'side', 'play', 'notch']) if (Array.isArray(o[k])) o[k] = o[k].map(parseLen);
      for (const k of ['k', 'h', 'below', 'above', 'recess', 'height', 'minH', 'setback']) if (o[k] != null) o[k] = parseLen(o[k]);
      if (typeof o.len !== 'function') { const d = o.len != null ? parseLen(o.len) : 0; o.len = L => L - d; }
      if (o.depth != null && typeof o.depth !== 'function') { const d = parseLen(o.depth); o.depth = L => L + d; }
      return o;
    }
    return null;
  }
  // the size a box should be for an opening and slide: what the designer aims for
  function drawerSize(open, s, o) {
    o = o || {};
    const W = parseLen(open.w), H = parseLen(open.h), D = parseLen(open.d), ts = o.side != null ? parseLen(o.side) : 0.5;
    const r64 = v => Math.round(v * 64) / 64, f16 = v => Math.floor(v * 16 + 1e-6) / 16;
    const inset = o.inset != null ? parseLen(o.inset) : 0, set = s.setback != null ? s.setback : 0.125;
    const room = D - set - inset;
    const L = o.length != null ? parseLen(o.length) : (s.lengths || []).filter(l => (s.kind === 'under' ? (s.depth ? s.depth(l) <= D - inset : s.len(l) <= room) : l <= room - 0.25)).pop();
    if (s.kind === 'side') { const c = (s.clear[0] + s.clear[1]) / 2; return { w: r64(W - 2 * c), h: f16(H - 0.25 - 0.25), d: L, length: L, clear: c }; }
    if (s.kind === 'under') { const wi = W - s.k; return { w: r64(wi + 2 * ts), inside: r64(wi), h: f16(H - s.h), d: L != null ? r64(s.len(L)) : null, length: L }; }
    if (s.kind === 'center') return { w: r64(W - 0.125), h: f16(H - 0.5), d: L, length: L };
    return { w: r64(W - 1 / 32), h: f16(H - 0.125), d: f16(D - 0.375), length: null };
  }
  // Pocket-hole heights up the end of a box front or back of height h (drawers.md §2.2): one hole on a
  // box under 3", two under 8", three on taller boxes.
  function drawerPockets(h) {
    h = parseLen(h);
    const e8 = v => Math.round(v * 8) / 8;
    if (h < 2) return [e8(h / 2)];
    if (h < 3) return [1.5];
    if (h < 8) return [1.25, e8(h - 1)];
    return [1.25, e8(0.68 * h), e8(h - 1)];
  }
  // first number in a screw description: '#6 x 3/8"' -> 0.375
  const screwLen = t => { const m = String(t || '').match(/[x×]\s*([0-9]+(?:[- ][0-9]+\/[0-9]+|\/[0-9]+|\.[0-9]+)?)\s*"?/i); if (!m) return null; try { return parseLen(m[1].trim()); } catch (e) { return null; } };
  const ctr = b => [0, 1, 2].map(a => (b.min[a] + b.max[a]) / 2);
  const within = (q, lo, hi, pad) => q.every((v, a) => v >= lo[a] - pad[a] && v <= hi[a] + pad[a]);
  const union = list => list.reduce((u, b) => u ? { min: u.min.map((v, k) => Math.min(v, b.min[k])), max: u.max.map((v, k) => Math.max(v, b.max[k])) } : { min: b.min.slice(), max: b.max.slice() }, null);
  // measure every declared drawer opening from the model; one row per opening, checks along the way
  function drawerChecks(M, plan, err, warn, pass) {
    const rows = [];
    const ids = v => [].concat(v == null ? [] : v).map(String);
    const insts = (list, lo, hi, pad) => {
      const out = [];
      for (const id of list) { const p = M.byId[id]; if (!p) continue; for (const I of p.instances) if (I.bbox && within(ctr(I.bbox), lo, hi, pad)) out.push({ p, I, b: I.bbox }); }
      return out;
    };
    (plan.drawers || []).forEach((d, di) => {
      const nm = d.name || 'Drawer ' + (di + 1), s = slideSpec(d.slide);
      if (!s) { err('drawer-slide', nm + ': slide "' + (typeof d.slide === 'string' ? d.slide : '?') + '" is not in the catalogue (' + Object.keys(SLIDES).join(', ') + '). Name one, or give the maker\'s numbers as an object.'); return; }
      const op = d.opening || {}, W = parseLen(op.w), H = parseLen(op.h), D = parseLen(op.d);
      const ats = Array.isArray(op.at && op.at[0]) ? op.at : [op.at || [0, 0, 0]];
      const L = d.length != null ? parseLen(d.length) : null;
      const boxIds = ids(d.box), slideIds = ids(d.slides), front = d.front || {}, frontIds = ids(front.part);
      const style = front.style || 'overlay';
      // a drawer may accept a maker's recommendation it departs from, with the reason (never an error)
      const waived = new Set(), warn0 = warn;
      warn = (code, msg, parts) => { const why = d.waive && d.waive[code]; if (!why) return warn0(code, msg, parts); if (!waived.has(code)) { waived.add(code); pass(code, msg.replace(/^[^:]*\(\d+ of \d+\): /, nm + ': ') + ' Accepted: ' + why); } };
      ats.forEach((at0, k) => {
        const at = at0.map(parseLen), lo = at, hi = [at[0] + W, at[1] + D, at[2] + H];
        const tag = nm + (ats.length > 1 ? ' (' + (k + 1) + ' of ' + ats.length + ')' : '');
        const box = insts(boxIds, lo, hi, [0, 1.5, 0]);
        const row = { name: nm, index: k, count: ats.length, slide: s, length: L, style, opening: { at, w: W, h: H, d: D }, parts: boxIds };
        rows.push(row);
        if (!box.length) { err('drawer-no-box', tag + ': no box part (' + boxIds.map(i => '#' + i).join(', ') + ') sits in the opening at ' + at.map(v => fmt(v)).join(', ') + '.', boxIds); return; }
        const B = union(box.map(x => x.b)), bw = B.max[0] - B.min[0], bh = B.max[2] - B.min[2], bd = B.max[1] - B.min[1];
        const sides = box.filter(x => (x.b.max[0] - x.b.min[0]) < 1.25 && (x.b.max[1] - x.b.min[1]) > bd * 0.6 && (x.b.max[2] - x.b.min[2]) > 0.75);
        const ts = sides.length ? Math.min(...sides.map(x => x.b.max[0] - x.b.min[0])) : null;
        const flat = box.filter(x => (x.b.max[2] - x.b.min[2]) < 0.8 && (x.b.max[0] - x.b.min[0]) > bw * 0.6).sort((a, c) => a.b.min[2] - c.b.min[2])[0];
        const recess = flat ? flat.b.min[2] - B.min[2] : null;
        const cl = [B.min[0] - lo[0], hi[0] - B.max[0]], below = B.min[2] - lo[2], above = hi[2] - B.max[2], rear = hi[1] - B.max[1];
        Object.assign(row, { box: { w: bw, h: bh, d: bd, side: ts, inside: ts != null ? bw - 2 * ts : null, recess, at: B.min }, clear: { left: cl[0], right: cl[1], below, above, rear, front: B.min[1] - lo[1] } });
        const tol = 1 / 128, eq = (a, b, t) => Math.abs(a - b) <= (t || 1 / 64);
        const fm = v => fmt(v) + ' (' + String(Math.round(v * 25.4 * 2) / 2) + ' mm)';   // undermount makers work in mm
        if (s.kind === 'side') {
          const bad = cl.filter(c => c < s.clear[0] - tol || c > s.clear[1] + tol);
          if (bad.length) err('drawer-clearance', tag + ': the ' + s.name + ' needs ' + fmt(s.clear[0]) + '–' + fmt(s.clear[1]) + ' between the box and the opening on each side, but the model leaves ' + cl.map(v => fmt(v)).join(' and ') + '. Box width should be ' + fmt(W - s.clear[0] - s.clear[1]) + ' (opening ' + fmt(W) + ' − 2 × ' + fmt((s.clear[0] + s.clear[1]) / 2) + '), not ' + fmt(bw) + '.', boxIds);
          else if (!eq(cl[0], cl[1], 1 / 32)) warn('drawer-centred', tag + ': the box is off centre in its opening (' + fmt(cl[0]) + ' left, ' + fmt(cl[1]) + ' right); both slides need the same gap.', boxIds);
          if (s.minH && bh < s.minH - tol) err('drawer-height', tag + ': a ' + fmt(bh) + ' box is shorter than the ' + fmt(s.minH) + ' this slide needs.', boxIds);
        } else if (s.kind === 'under') {
          const want = W - s.k;
          if (ts != null && !eq(bw - 2 * ts, want, 1 / 32)) err('drawer-inside-width', tag + ': the ' + s.name + ' needs an inside width of opening − ' + fm(s.k) + ' = ' + fmt(want) + ', but the box is ' + fmt(bw - 2 * ts) + ' inside (' + fmt(bw) + ' outside with ' + fmt(ts) + ' sides). Box width should be ' + fmt(want + 2 * ts) + '.', boxIds);
          if (ts != null && (ts > s.side[1] + tol || ts < s.side[0] - tol)) err('drawer-side-thickness', tag + ': ' + fmt(ts) + ' box sides; the ' + s.name + ' takes ' + fm(s.side[0]) + ' to ' + fm(s.side[1]) + '.', boxIds);
          if (bh > H - s.h + tol) err('drawer-height', tag + ': a ' + fmt(bh) + ' box is too tall for a ' + fmt(H) + ' opening on this slide (at most opening − ' + fm(s.h) + ' = ' + fmt(H - s.h) + ').', boxIds);
          if (below < s.below - tol) err('drawer-under', tag + ': the box sits ' + fmt(below) + ' above the opening floor; the runner needs ' + fm(s.below) + ' under it.', boxIds);
          if (recess != null && s.recess && recess < s.recess - tol) err('drawer-recess', tag + ': the bottom is ' + fm(recess) + ' up from the bottom of the sides; this slide needs it at least ' + fm(s.recess) + ' up so the runner fits underneath.', boxIds);
          if (L != null && !eq(bd, s.len(L), 1 / 16)) err('drawer-length', tag + ': a ' + fmt(L) + ' ' + s.name + ' needs a box ' + fmt(s.len(L)) + ' long; the model\'s is ' + fmt(bd) + '.', boxIds);
          if (L != null && s.depth && D < s.depth(L) - tol) err('drawer-depth', tag + ': a ' + fmt(L) + ' runner needs at least ' + fmt(s.depth(L)) + ' inside the cabinet; the opening is ' + fmt(D) + ' deep. Use a shorter runner.', boxIds);
          if (s.minIn && ts != null && bw - 2 * ts < s.minIn) warn('drawer-narrow', tag + ': ' + fmt(bw - 2 * ts) + ' inside is narrower than the ' + fmt(s.minIn) + ' the locking devices need.', boxIds);
          if (s.notch) row.notch = s.notch;
        } else if (s.kind === 'center' || s.kind === 'wood') {
          const play = W - bw;
          if (play < s.play[0] - tol || play > s.play[1] + tol) warn('drawer-play', tag + ': ' + fmt(play) + ' of side play in total; a ' + (s.kind === 'wood' ? 'fitted drawer on wood runners' : 'centre-mount drawer') + ' wants ' + fmt(s.play[0]) + '–' + fmt(s.play[1]) + '.', boxIds);
        }
        if (s.kind !== 'under') {
          if (below < -tol || above < -tol) err('drawer-height', tag + ': the box runs outside its opening (' + fmt(below) + ' below, ' + fmt(above) + ' above).', boxIds);
          else if (s.kind !== 'wood' && (below < 0.125 - tol || above < 0.125 - tol)) warn('drawer-gap', tag + ': the box is ' + fmt(below) + ' over the surface below and ' + fmt(above) + ' under the one above; leave at least 1/8" (1/4" is usual) so it runs free.', boxIds);
        }
        // slides: the right number, the right length, inside the case
        if (s.kind !== 'wood') {
          const sl = insts(slideIds, lo, hi, [1, 1, 0.5]);
          const need = s.kind === 'center' ? 1 : 2;
          if (!slideIds.length) warn('drawer-no-slides', tag + ': no slide part is named, so the slides are not on the material list or in the model.', boxIds);
          else if (sl.length !== need) err('drawer-slides', tag + ': the model has ' + sl.length + ' slide' + (sl.length === 1 ? '' : 's') + ' in this opening; it needs ' + need + '.', slideIds);
          const sb = sl.length ? union(sl.map(x => x.b)) : null, slen = sb ? sb.max[1] - sb.min[1] : null;
          if (L != null && sb && !eq(slen, L, 1 / 8)) warn('drawer-slide-length', tag + ': the slide is modeled ' + fmt(slen) + ' long but the drawer names a ' + fmt(L) + ' slide.', slideIds);
          if (L != null && s.lengths && !s.lengths.some(l => eq(l, L))) warn('drawer-slide-length', tag + ': ' + s.name + ' does not come in ' + fmt(L) + '; it comes in ' + s.lengths.map(l => fmt(l, { unit: false })).join(', ') + '.', slideIds);
          if (s.kind === 'side' && L != null) {
            if (bd < L - 1 / 16) err('drawer-length', tag + ': the box is ' + fmt(bd) + ' long, shorter than its ' + fmt(L) + ' slide; the drawer member needs the full length of the box side.', boxIds);
            if (sb && sb.max[1] > hi[1] + tol) err('drawer-depth', tag + ': the slide runs ' + fmt(sb.max[1] - hi[1]) + ' past the back of the opening. Use a shorter slide.', slideIds);
            else if (!sb && (s.setback || 0) + L > D + tol) err('drawer-depth', tag + ': a ' + fmt(L) + ' slide set back ' + fmt(s.setback || 0) + ' does not fit a ' + fmt(D) + ' deep opening.', boxIds);
          }
          if (L != null && s.maxW && bw > s.maxW(L, bh) + tol) warn('drawer-wide', tag + ': a ' + fmt(bw) + ' wide box is wider than this slide is rated for (' + fmt(s.maxW(L, bh)) + ' with ' + fmt(L) + ' slides). Use a heavier slide or a narrower drawer.', boxIds);
          if (sb) row.slideAt = { centre: (sb.min[2] + sb.max[2]) / 2 - lo[2], setback: sb.min[1] - lo[1], bottom: sb.min[2] - lo[2] };
        }
        // the slide screws against the bottom groove and the side, and the pocket holes (drawers.md §6)
        if (flat && ts != null) {
          const tb = flat.b.max[2] - flat.b.min[2], gd = ((flat.b.max[0] - flat.b.min[0]) - (bw - 2 * ts)) / 2;
          const gTop = recess + tb;   // top of the groove above the bottom edge of the box
          Object.assign(row.box, { bottomT: tb, bottom: { w: flat.b.max[0] - flat.b.min[0], l: flat.b.max[1] - flat.b.min[1] }, groove: gd > 1 / 64 ? { up: recess, w: tb, depth: gd, top: gTop } : null });
          if (s.kind === 'side' && row.slideAt) {
            const line = row.slideAt.centre - below, adj = s.adjust != null ? s.adjust : 1 / 16;
            const low = line - adj - 0.07;   // a #6–#8 shank, with the slide adjusted all the way down
            row.screwLine = { line, low, adjust: adj };
            if (low < gTop - tol) err('drawer-groove-screw', tag + ': the slide screws run ' + fmt(line) + ' up the box side; adjusted all the way down (' + fmt(adj) + ') a screw reaches ' + fmt(low) + ', inside the bottom groove, which runs ' + fmt(recess) + ' to ' + fmt(gTop) + ' up. Raise the slide or lower the groove.', boxIds.concat(slideIds));
            let len = screwLen(d.slide_screw), from = 'the drawer record';
            if (len == null) {
              const b = (plan.bores || []).find(x => /slide/i.test((x.label || '') + ' ' + (x.id || '')) && x.len && [].concat(x.copies || [x]).some(c => c && c.at && c.at[0] >= B.min[0] - 0.05 && c.at[0] <= B.max[0] + 0.05));
              if (b) { len = parseLen(b.len); from = 'bore ' + b.id; }
            }
            if (len == null && screwLen(s.screws) != null) { len = screwLen(s.screws); from = 'the ' + s.name + ' sheet'; }
            const assumed = len == null;
            if (assumed) { len = 0.5; from = 'assumed: the 1/2" screws most slides come with'; }
            const into = len - 1 / 16;   // the drawer member's steel takes about 1/16"
            row.slideScrew = { len, from, into, assumed };
            if (into > ts - 1 / 16 + tol) warn('drawer-slide-screw', tag + ': ' + fmt(len) + ' slide screws (' + from + ') go about ' + fmt(into) + ' into ' + fmt(ts) + ' box sides and can dimple through. Use 3/8" screws (give them as slide_screw), and test-drive one into scrap first.', boxIds.concat(slideIds));
          }
          const pocket = d.joinery === 'pocket' || (plan.joints || []).some(j => /pocket/i.test((j.fasteners || '') + ' ' + (j.title || '')) && [].concat(j.parts || []).map(String).some(id => boxIds.includes(id)));
          if (pocket) {
            const holes = drawerPockets(bh), lowH = Math.min(...holes);
            row.pockets = holes;
            if (lowH - 0.1875 < gTop - tol) warn('drawer-pocket', tag + ': the lowest pocket hole, ' + fmt(lowH) + ' up a ' + fmt(bh) + ' box, runs into the bottom groove (' + fmt(gTop) + ' up); move it up or use one hole.', boxIds);
            if (row.screwLine) for (const hz of holes) if (Math.abs(hz - row.screwLine.line) < 0.1875 - tol) { warn('drawer-pocket', tag + ': a pocket screw ' + fmt(hz) + ' up meets the slide\'s front screw at ' + fmt(row.screwLine.line) + '; move the hole at least 3/16" off the slide line.', boxIds); break; }
          }
        }
        if (s.kind === 'side' && cl.rear < 0.25 - tol && cl.rear > -tol) warn('drawer-rear', tag + ': the box stops ' + fmt(cl.rear) + ' short of the back; leave at least 1/4" behind it (a shorter slide, or a shallower box).', boxIds);
        // sizes taken from estimates, not a tape (drawers.md §0)
        const est = op.estimated === true ? ['w', 'h', 'd'] : [].concat(op.estimated || []);
        if (est.length) { row.estimated = est; if (k === 0) warn('drawer-estimated', nm + ': the opening ' + est.map(x => ({ w: 'width', h: 'height', d: 'depth' })[x] || x).join(', ') + ' ' + (est.length > 1 ? 'are' : 'is') + ' estimated. Measure before cutting: inside width at each slide height, front and back; depth at the bottom and top; height between rails.', boxIds); }
        // the front: inset reveals or overlay
        if (frontIds.length) {
          const fr = insts(frontIds, lo, hi, [3, 3, 3]).filter(x => x.b.max[1] <= B.min[1] + 1.25).sort((a, c) => Math.hypot(ctr(a.b)[0] - (lo[0] + hi[0]) / 2, ctr(a.b)[2] - (lo[2] + hi[2]) / 2) - Math.hypot(ctr(c.b)[0] - (lo[0] + hi[0]) / 2, ctr(c.b)[2] - (lo[2] + hi[2]) / 2))[0];
          if (!fr) warn('drawer-front', tag + ': no front (' + frontIds.map(i => '#' + i).join(', ') + ') in front of this opening.', frontIds);
          else {
            const F = fr.b, fw = F.max[0] - F.min[0], fh = F.max[2] - F.min[2], ft = F.max[1] - F.min[1];
            const ed = { left: lo[0] - F.min[0], right: F.max[0] - hi[0], bottom: lo[2] - F.min[2], top: F.max[2] - hi[2] };   // + overlay, − reveal
            row.front = { id: fr.p.id, w: fw, h: fh, t: ft, edges: ed };
            if (style === 'inset') {
              const g = Object.values(ed).map(v => -v);
              if (g.some(v => v < 1 / 64 - tol)) err('drawer-front-fit', tag + ': the inset front is ' + fmt(fw) + ' × ' + fmt(fh) + ' in a ' + fmt(W) + ' × ' + fmt(H) + ' opening; it needs a gap all round (1/16"–1/8").', frontIds);
              else if (g.some(v => v > 0.1875 + tol)) warn('drawer-front-fit', tag + ': the inset front leaves ' + g.map(v => fmt(v)).join(', ') + ' gaps; more than 3/16" reads as a mistake.', frontIds);
              if (s.kind === 'side' && row.slideAt && row.slideAt.setback < ft - tol) err('drawer-setback', tag + ': with an inset front the slide must be set back the front\'s thickness plus 1/8" (' + fmt(ft + 0.125) + '); it is ' + fmt(row.slideAt.setback) + '.', slideIds);
            } else if (B.min[0] < F.min[0] - tol || B.max[0] > F.max[0] + tol || B.min[2] < F.min[2] - 0.5) warn('drawer-front-cover', tag + ': the box shows past its ' + style + ' front.', frontIds);
          }
        }
        // the pull screw: through everything it holds, plus about 1/4"
        const pl = d.pull;
        if (pl && pl.screw && row.front) {
          const m = String(pl.screw).match(/x\s*([0-9\-\/. ]+)"?\s*$/i) || String(pl.screw).match(/×\s*([0-9\-\/. ]+)"?\s*$/);
          const len = m ? (() => { try { return parseLen(m[1].trim()); } catch (e) { return null; } })() : null;
          const stack = row.front.t + (pl.through_box ? (box.filter(x => x.b.max[1] - x.b.min[1] < 1.25 && x.b.min[1] <= B.min[1] + 1e-3).map(x => x.b.max[1] - x.b.min[1])[0] || 0) : 0);
          row.pullStack = stack;
          if (len != null && (len < stack + 0.125 - tol || len > stack + 0.5 + tol)) warn('drawer-pull-screw', tag + ': a ' + fmt(len) + ' pull screw through ' + fmt(stack) + ' of wood; use about ' + fmt(stack + 0.25) + '.', frontIds);
        }
      });
      warn = warn0;
    });
    // drawer marks: bay (left to right, when there is more than one) and position counting up from the bottom
    const bays = [];
    for (const r of rows) { const x = Math.round(r.opening.at[0] * 16); let b = bays.find(v => Math.abs(v.x - x) <= 2); if (!b) bays.push(b = { x, rows: [] }); b.rows.push(r); }
    bays.sort((a, b) => a.x - b.x);
    bays.forEach((b, bi) => {
      b.rows.sort((p, q) => p.opening.at[2] - q.opening.at[2]);
      const floor = b.rows[0].opening.at[2];
      b.rows.forEach((r, i) => {
        const rec = (plan.drawers || []).find(x => (x.name || '') === r.name) || {};
        const given = [].concat(rec.marks || [])[r.index];
        r.mark = given || (bays.length > 1 ? String.fromCharCode(65 + bi) + '·' : '') + (i + 1);
        r.bay = bi; r.floor = floor;
      });
    });
    rows.bays = bays.length;
    if (rows.some(r => r.box)) pass('drawers', rows.length + ' drawer opening' + (rows.length === 1 ? '' : 's') + ' measured against the slide maker\'s clearances.');
    return rows;
  }

  // ---------- doors: hinge catalogue, sizing and checks (references/doors.md) ----------
  // Millimetres, as the hinge makers publish them. overlay: the door's overlay on the face the hinge
  // mounts to = k + C − H (C = cup boring distance from the door edge, H = mounting plate height);
  // an inset door's reveal is −(k + C − H). adj = side adjustment either way after hanging. reveal =
  // the maker's minimum reveal at the hinge edge by door thickness (rows) and cup distance (cols).
  const BLUM_REVEAL = { C: [3, 4, 5, 6, 7], T: { 16: [0.5, 0.5, 0.5, 0.5, 0.5], 19: [1, 1, 0.9, 0.9, 0.9], 22: [1.8, 1.7, 1.7, 1.6, 1.6], 24: [2.7, 2.5, 2.4, 2.3, 2.2], 26: [4.3, 3.8, 3.4, 3.2, 3] } };
  const SALICE_REVEAL = { C: [3, 4, 5, 6], T: { 16: [0.5, 0.5, 0.5, 0.5], 17: [0.7, 0.7, 0.7, 0.7], 18: [0.9, 0.9, 0.9, 0.9], 19: [1.2, 1.2, 1.2, 1.2], 20: [1.5, 1.5, 1.5, 1.5], 21: [1.8, 1.8, 1.8, 1.8], 22: [2.4, 2.1, 2.1, 2.1], 23: [3.7, 2.7, 2.6, 2.5], 24: [5.1, 4.1, 3.1, 3], 25: [6.5, 5.5, 4.1, 3.5], 26: [7.8, 6.8, 5.4, 4.4] } };
  const GRASS_REVEAL = { C: [3, 4, 5, 6, 7], T: { 16: [0.6, 0.6, 0.6, 0.6, 0.6], 17: [0.6, 0.6, 0.6, 0.6, 0.6], 18: [0.7, 0.7, 0.7, 0.7, 0.7], 19: [0.9, 0.9, 0.9, 0.9, 0.9], 20: [1.1, 1.1, 1.1, 1.1, 1.1], 21: [1.4, 1.3, 1.3, 1.3, 1.3], 22: [1.6, 1.6, 1.6, 1.5, 1.5], 24: [2.4, 2.1, 2.1, 2.1, 2] } };
  const HETTICH_REVEAL = { C: [3, 4, 4.5, 5, 6, 7], T: { 15: [0.2, 0.2, 0.2, 0.2, 0.2, 0.2], 16: [0.3, 0.3, 0.3, 0.3, 0.3, 0.3], 17: [0.4, 0.4, 0.4, 0.4, 0.4, 0.4], 18: [0.6, 0.6, 0.6, 0.6, 0.6, 0.5], 19: [0.8, 0.8, 0.8, 0.8, 0.7, 0.7], 20: [1.1, 1, 1, 1, 1, 0.9], 21: [1.4, 1.3, 1.3, 1.3, 1.2, 1.2], 22: [2.2, 1.8, 1.7, 1.6, 1.6, 1.5], 23: [3, 2.6, 2.4, 2.2, 2, 1.9], 24: [3.9, 3.4, 3.2, 3, 2.6, 2.4] } };
  const blum = { cup: 35, depth: 13, C: [3, 7], adj: 2, plates: [0, 3, 6, 9], t: [16, 26], reveal: BLUM_REVEAL, angle: 110, pattern: '45/9.5', plateSet: 37, screws: '#6 × 5/8" pan-head (plate), #6 × 1/2" (cup)', source: 'Blum CLIP top BLUMOTION 110° planning sheet (Blum Inc. catalogue p. 12)' };
  const salice = { cup: 35, depth: 11.5, C: [3, 6], adj: 2, plates: [0, 1.5, 3, 5], t: [16, 26], reveal: SALICE_REVEAL, angle: 110, pattern: '45/9.5', plateSet: 37, screws: '#6 × 5/8" pan-head', source: 'Salice Concealed Hinges for the Cabinet, USA catalogue (overlay formulas p. 4, minimum reveal p. 70)' };
  const grass = { cup: 35, depth: 12.6, C: [3, 7], adj: 2, plates: [0, 2, 3], t: [16, 24], reveal: GRASS_REVEAL, angle: 110, pattern: '45/9.5', plateSet: 37, screws: '#6 × 5/8" pan-head', source: 'Grass Tiomos 110 catalogue pages (planning dimensions, minimum reveal)' };
  const hettich = { cup: 35, depth: 13, C: [3, 7], adj: 2, plates: [0, 1.5, 3, 5], t: [15, 24], reveal: HETTICH_REVEAL, angle: 110, pattern: 'TH 52/5.5', plateSet: 37, screws: '#6 × 5/8" pan-head or 5 mm Euro screws', source: 'Hettich Sensys brochure HUK 14987 (8645i planning tables)' };
  const HINGES = {
    'blum-clip-top-110': Object.assign({}, blum, { kind: 'overlay', name: 'Blum CLIP top BLUMOTION 110° full overlay (71B3550)', k: 11, cabinet: 'frameless' }),
    'blum-clip-top-110-half': Object.assign({}, blum, { kind: 'overlay', name: 'Blum CLIP top BLUMOTION 110° half overlay (71B3650)', k: 1.5, cabinet: 'frameless' }),
    'blum-clip-top-110-inset': Object.assign({}, blum, { kind: 'inset', name: 'Blum CLIP top BLUMOTION 110° inset (71B3750)', k: -7, cabinet: 'frameless' }),
    'blum-compact-39c': { kind: 'fixed', name: 'Blum COMPACT BLUMOTION 39C face-frame hinge', cabinet: 'face-frame', overlays: [1, 1.25, 1.3125, 1.375, 1.5, 1.5625], frameT: 0.75, cup: 35, depth: 13, C: [3, 3], t: [16, 26], reveal: BLUM_REVEAL, angle: 107, pattern: '45/9.5', screws: '#6 × 5/8" into the frame', source: 'Blum COMPACT BLUMOTION 39C programme (overlay = model suffix ÷ 16")' },
    'salice-110': Object.assign({}, salice, { kind: 'overlay', name: 'Salice 200 series 110° full overlay ("A" crank, C2P6A99)', k: 15, cabinet: 'frameless' }),
    'salice-110-half': Object.assign({}, salice, { kind: 'overlay', name: 'Salice 200 series 110° half overlay ("G" crank)', k: 6, cabinet: 'frameless' }),
    'salice-110-inset': Object.assign({}, salice, { kind: 'inset', name: 'Salice 200 series 110° inset ("P" crank)', k: -2, cabinet: 'frameless' }),
    'salice-110-face-frame': Object.assign({}, salice, { kind: 'overlay', name: 'Salice 110° 1/2" overlay face-frame hinge ("D" crank)', k: 10, cabinet: 'face-frame' }),
    'grass-tiomos-110': Object.assign({}, grass, { kind: 'overlay', name: 'Grass Tiomos 110 full overlay (crank 0, F028138519)', k: 15, cabinet: 'frameless' }),
    'grass-tiomos-110-k3': Object.assign({}, grass, { kind: 'overlay', name: 'Grass Tiomos 110 overlay (crank 3, F028138520)', k: 12, cabinet: 'frameless' }),
    'grass-tiomos-110-half': Object.assign({}, grass, { kind: 'overlay', name: 'Grass Tiomos 110 half overlay (crank 9.5, F028138521)', k: 5.5, cabinet: 'frameless' }),
    'hettich-sensys-110': Object.assign({}, hettich, { kind: 'overlay', name: 'Hettich Sensys 8645i 110° full overlay', k: 12.5, cabinet: 'frameless' }),
    'hettich-sensys-110-half': Object.assign({}, hettich, { kind: 'overlay', name: 'Hettich Sensys 8645i 110° half overlay', k: 3, cabinet: 'frameless' }),
    'hettich-sensys-110-inset': Object.assign({}, hettich, { kind: 'inset', name: 'Hettich Sensys 8645i 110° inset', k: -4, cabinet: 'frameless' }),
    'butt-hinge': { kind: 'butt', name: 'Butt hinges, mortised (inset doors)', cabinet: 'any', t: [0, 99], source: 'traditional; see doors.md' }
  };
  // a door's hinge: a catalogue key, or an object (optionally { like: key, ...overrides })
  function hingeSpec(h) {
    if (typeof h === 'string') return HINGES[h] ? Object.assign({ key: h }, HINGES[h]) : null;
    if (h && typeof h === 'object') return Object.assign({ key: h.like || 'custom' }, h.like && HINGES[h.like] ? HINGES[h.like] : {}, h);
    return null;
  }
  // the maker's minimum reveal (mm) for a door thickness and cup distance: interpolated between rows
  function hingeReveal(s, Tmm, Cmm) {
    const R = s && s.reveal; if (!R) return null;
    let ci = 0; R.C.forEach((c, i) => { if (c <= Cmm + 1e-6) ci = i; });
    const ts = Object.keys(R.T).map(Number).sort((a, b) => a - b);
    if (Tmm <= ts[0]) return R.T[ts[0]][ci];
    for (let i = 1; i < ts.length; i++) if (Tmm <= ts[i]) { const a = ts[i - 1], b = ts[i], u = (Tmm - a) / (b - a); return Math.round((R.T[a][ci] * (1 - u) + R.T[b][ci] * u) * 10) / 10; }
    return R.T[ts[ts.length - 1]][ci];
  }
  // the cup distance and plate that give an overlay (mm, negative = inset reveal): the plate that
  // leaves the cup distance nearest the middle of its range, so the adjustment is spent evenly
  function hingeSetup(s, overlayMM) {
    if (!s || s.kind === 'butt') return null;
    if (s.kind === 'fixed') { const o = s.overlays.map(v => v * 25.4).reduce((a, b) => Math.abs(b - overlayMM) < Math.abs(a - overlayMM) ? b : a); return { C: s.C[0], H: 0, overlay: o, fits: Math.abs(o - overlayMM) <= 1 }; }
    const mid = (s.C[0] + s.C[1]) / 2, opts = [];
    for (const H of s.plates || [0]) { const C = Math.round((overlayMM - s.k + H) * 2) / 2; if (C >= s.C[0] - 1e-6 && C <= s.C[1] + 1e-6) opts.push({ C, H, overlay: s.k + C - H }); }
    if (!opts.length) return { fits: false, C: null, H: null };
    opts.sort((a, b) => Math.abs(a.C - mid) - Math.abs(b.C - mid) || a.H - b.H);
    return Object.assign({ fits: true }, opts[0]);
  }
  // hinges a door needs: Salice's chart by height and weight; Blum adds one over 600 mm wide
  function hingeCount(h, lb, w) {
    const n = h <= 36 && lb <= 20 ? 2 : h <= 60 && lb <= 40 ? 3 : h <= 84 && lb <= 60 ? 4 : 5;
    return n + (w > 600 / 25.4 ? 1 : 0);
  }
  // pounds per cubic inch, for the hinge count: plywood ~42 pcf, MDF ~48, hardwood ~40, softwood ~28, glass 156
  function density(mat) {
    const m = String(mat || '').toLowerCase();
    return /mdf|hdf/.test(m) ? 48 / 1728 : /glass/.test(m) ? 156 / 1728 : /ply|birch|melamine|particle/.test(m) ? 42 / 1728 : /pine|fir|cedar|spruce|poplar/.test(m) ? 28 / 1728 : 40 / 1728;
  }
  const solidWood = mat => !/ply|mdf|hdf|melamine|particle|glass|steel|board/i.test(String(mat || ''));
  // door sizes for an opening: what the designer aims for. o: style, leaves (1|2), frame (the case
  // edge or frame member width around the opening, one number or {left,right,top,bottom}), reveal at
  // exposed edges, gap between leaves, overlay (face frame and partial overlay)
  function doorSize(open, o) {
    o = o || {};
    const W = parseLen(open.w), H = parseLen(open.h), n = o.leaves || 1, style = o.style || 'full-overlay';
    const fr = typeof o.frame === 'object' && o.frame ? o.frame : { left: o.frame, right: o.frame, top: o.frame, bottom: o.frame };
    const f = k => fr[k] != null ? parseLen(fr[k]) : 0.75;
    const rev = o.reveal != null ? parseLen(o.reveal) : style === 'inset' ? 0.09375 : 0.0625, gap = o.gap != null ? parseLen(o.gap) : style === 'inset' ? 0.09375 : 0.125;
    const r32 = v => Math.floor(v * 32 + 1e-6) / 32;
    let ov;
    if (style === 'inset') ov = { left: -rev, right: -rev, top: -rev, bottom: -rev };
    else if (style === 'full-overlay') ov = { left: f('left') - rev, right: f('right') - rev, top: f('top') - rev, bottom: f('bottom') - rev };
    else if (style === 'half-overlay') ov = { left: f('left') / 2 - gap / 2, right: f('right') / 2 - gap / 2, top: f('top') - rev, bottom: f('bottom') - rev };
    else { const v = o.overlay != null ? parseLen(o.overlay) : 0.5; ov = { left: v, right: v, top: v, bottom: v }; }
    const total = W + ov.left + ov.right, w = r32((total - (n - 1) * gap) / n), h = r32(H + ov.top + ov.bottom);
    return { w, h, leaves: n, overlay: ov, gap: n > 1 ? gap : null, reveal: rev, overlayMM: Math.round(ov.left * 25.4 * 10) / 10 };
  }
  function doorChecks(M, plan, err, warn, pass) {
    const rows = [], tol = 1 / 128, ids = v => [].concat(v == null ? [] : v).map(String), fm = v => fmt(v) + ' (' + (Math.round(v * 254) / 10) + ' mm)';
    const insts = (list, lo, hi, pad) => { const out = []; for (const id of list) { const p = M.byId[id]; if (!p) continue; for (const I of p.instances) if (I.bbox && within(ctr(I.bbox), lo, hi, pad)) out.push({ p, I, b: I.bbox }); } return out; };
    const cupBores = (plan.bores || []).filter(b => b.kind === 'hole' && /cup|hinge/i.test(b.label || '') && parseLen(b.d) > 1);
    (plan.doors || []).forEach((d, di) => {
      const nm = d.name || 'Door ' + (di + 1), s = hingeSpec(d.hinge);
      if (!s) { err('door-hinge', nm + ': hinge "' + (typeof d.hinge === 'string' ? d.hinge : '?') + '" is not in the catalogue (' + Object.keys(HINGES).join(', ') + '). Name one, or give the maker\'s numbers as an object.'); return; }
      const op = d.opening || {}, W = parseLen(op.w), H = parseLen(op.h), style = d.style || 'full-overlay', cab = d.cabinet || s.cabinet || 'frameless';
      const ats = Array.isArray(op.at && op.at[0]) ? op.at : [op.at || [0, 0, 0]];
      const fr0 = d.frame == null ? 0.75 : d.frame, fr = typeof fr0 === 'object' ? fr0 : { left: fr0, right: fr0, top: fr0, bottom: fr0 }, f = k => fr[k] != null ? parseLen(fr[k]) : 0.75;
      const leafIds = ids(d.leaves), hingeIds = ids(d.hinges);
      const waived = new Set(), warn0 = warn, err0 = err;
      warn = (code, msg, parts) => { const why = d.waive && d.waive[code]; if (!why) return warn0(code, msg, parts); if (!waived.has(code)) { waived.add(code); pass(code, msg + ' Accepted: ' + why); } };
      if (s.kind !== 'butt' && s.cabinet !== 'any' && s.cabinet !== cab) warn('door-hinge-type', nm + ': the ' + s.name + ' is made for ' + s.cabinet + ' cabinets; this one is ' + cab + '.', hingeIds);
      if (s.kind === 'inset' && style !== 'inset') err('door-hinge-type', nm + ': an inset hinge (' + s.name + ') cannot hang a ' + style + ' door.', hingeIds);
      if (s.kind === 'overlay' && style === 'inset') err('door-hinge-type', nm + ': an overlay hinge (' + s.name + ') cannot hang an inset door; use the maker\'s inset (full-crank) version.', hingeIds);
      ats.forEach((at0, k) => {
        const at = at0.map(parseLen), lo = [at[0], at[1], at[2]], hi = [at[0] + W, at[1], at[2] + H];
        const tag = nm + (ats.length > 1 ? ' (' + (k + 1) + ' of ' + ats.length + ')' : '');
        const row = { name: nm, index: k, count: ats.length, hinge: s, style, cabinet: cab, opening: { at, w: W, h: H }, frame: { left: f('left'), right: f('right'), top: f('top'), bottom: f('bottom') }, leaves: [] };
        rows.push(row);
        const lv = insts(leafIds, [lo[0] - 3, lo[1] - 3, lo[2] - 3], [hi[0] + 3, lo[1] + 2, hi[2] + 3], [0, 0, 0]).sort((a, c) => a.b.min[0] - c.b.min[0]);
        if (!lv.length) { err('door-no-leaf', tag + ': no door (' + leafIds.map(i => '#' + i).join(', ') + ') hangs in front of the opening at ' + at.map(v => fmt(v)).join(', ') + '.', leafIds); return; }
        // A door hinged on one side is one leaf. Two leaves in front of a one-sided opening is how a pair
        // reads when each door is declared on its own over the shared opening (or when leaves names a
        // door's stiles): checked leaf by leaf, the second door "has no hinge" on its meeting edge, which
        // moving hinges can never fix. Say what is wrong instead.
        if ((d.hinged === 'left' || d.hinged === 'right') && lv.length > 1) {
          const at2 = lv.map(x => '#' + x.p.id + ' at x ' + fmt(x.b.min[0]) + '–' + fmt(x.b.max[0])).join(', ');
          err('door-leaves', tag + ': declared hinged \'' + d.hinged + '\' (one door), but ' + lv.length + ' leaves hang in front of its ' + fmt(W) + ' wide opening (' + at2 + '). ' +
            'Two doors sharing one opening are one doors entry with hinged: \'pair\' (hinged on the outer edges). A door with its own opening (a divider or mullion between) gets an entry whose opening is just that door\'s, with only its own part in leaves. ' +
            'leaves names the whole door, not its stiles or rails. The hinges are not the problem.', leafIds);
          return;
        }
        const pair = lv.length > 1, hinged = d.hinged || (pair ? 'pair' : 'left');
        if (hinged === 'pair' && lv.length !== 2) err('door-leaves', tag + ': a pair of doors needs two leaves in the opening; the model has ' + lv.length + '.', leafIds);
        const Cmm = d.cup != null ? Number(d.cup) : null, Hmm = d.plate != null ? Number(d.plate) : 0;
        lv.forEach((x, li) => {
          const B = x.b, w = B.max[0] - B.min[0], h = B.max[2] - B.min[2], t = B.max[1] - B.min[1];
          const ed = { left: lo[0] - B.min[0], right: B.max[0] - hi[0], bottom: lo[2] - B.min[2], top: B.max[2] - hi[2] };   // + overlay, − reveal
          const side = hinged === 'pair' ? (li === 0 ? 'left' : 'right') : hinged;
          const lb = w * h * t * density(x.p.material), Tmm = t * 25.4;
          const L = { id: x.p.id, w, h, t, edges: ed, side, weight: lb, material: x.p.material };
          row.leaves.push(L);
          const ltag = tag + (lv.length > 1 ? ', ' + side + ' door' : '');
          // thickness against the hinge
          if (s.t && (Tmm > s.t[1] + 0.3)) err('door-thickness', ltag + ': a ' + fm(t) + ' door is thicker than the ' + s.name + ' takes (' + s.t[1] + ' mm).', [x.p.id]);
          else if (s.t && Tmm < s.t[0] - 0.3) warn('door-thickness', ltag + ': a ' + fm(t) + ' door is thinner than the ' + s.name + ' is made for (' + s.t[0] + ' mm); the cup leaves too little wood behind it.', [x.p.id]);
          // hinges along the hinge edge
          if (s.kind !== 'butt' || hingeIds.length) {
            const ex = side === 'left' ? B.min[0] : B.max[0];
            const hs = insts(hingeIds, [ex - 2.5, B.min[1] - 1, B.min[2]], [ex + 2.5, B.max[1] + 4, B.max[2]], [0, 0, 0]).map(q => ctr(q.b)[2] - B.min[2]).sort((a, c) => a - c);
            L.hinges = hs; L.need = hingeCount(h, lb, w);
            if (!hingeIds.length) warn('door-no-hinges', ltag + ': no hinge part is named, so the hinges are not on the material list or in the model.', [x.p.id]);
            else if (!hs.length) {
              // where the hinges are instead, so the fix is a move and not a guess
              const all = hingeIds.flatMap(id => (M.byId[id] ? M.byId[id].instances : []).filter(I => I.bbox).map(I => ctr(I.bbox)));
              const near = all.sort((a, c) => Math.abs(a[0] - ex) - Math.abs(c[0] - ex))[0];
              const where = !all.length ? ' The hinge part has no copies in the model.'
                : ' The nearest hinge centre is at x ' + fmt(near[0]) + ', y ' + fmt(near[1]) + ', z ' + fmt(near[2]) + '; one counts when its centre is within 2-1/2" of the door\'s ' + side + ' edge (x ' + fmt(ex) + '), from 1" in front of the door to 4" behind it, between its top and bottom.';
              err('door-hinges', ltag + ': no hinge (' + hingeIds.map(i => '#' + i).join(', ') + ') sits on the ' + side + ' edge of this door.' + where, hingeIds);
            }
            else {
              if (hs.length < L.need) err('door-hinge-count', ltag + ': a ' + fmt(h) + ' tall, ' + fmt(w) + ' wide door weighing about ' + Math.round(lb) + ' lb needs ' + L.need + ' hinges (Salice: 2 to 36" and 20 lb, 3 to 60" and 40 lb, 4 to 84" and 60 lb; Blum: one more over 600 mm wide); the model has ' + hs.length + '.', hingeIds);
              const ends = [hs[0], h - hs[hs.length - 1]];
              if (ends.some(e => e < 2 - tol || e > 6 + tol)) warn('door-hinge-position', ltag + ': hinge centres ' + ends.map(e => fmt(e)).join(' and ') + ' from the door ends; set them about 3"–4" in (2" to 6").', hingeIds);
            }
          }
          // overlay or reveal at the hinge edge, from the hinge maker's formula
          const hov = ed[side];
          if (s.kind === 'overlay' || s.kind === 'inset') {
            const C = Cmm != null ? Cmm : (hingeSetup(s, hov * 25.4) || {}).C;
            const Hh = Cmm != null ? Hmm : ((hingeSetup(s, hov * 25.4) || {}).H || 0);
            L.cup = C; L.plate = Hh;
            if (C == null) err('door-overlay', ltag + ': the door ' + (hov >= 0 ? 'overlays the ' + side + ' edge by ' + fm(hov) : 'leaves a ' + fm(-hov) + ' reveal') + ', which no cup distance (' + s.C[0] + '–' + s.C[1] + ' mm) and plate (' + (s.plates || [0]).join(', ') + ' mm) on the ' + s.name + ' gives (overlay = ' + s.k + ' + cup distance − plate). Change the door size or the hinge.', [x.p.id]);
            else {
              if (C < s.C[0] - 1e-6 || C > s.C[1] + 1e-6) err('door-cup', ltag + ': a ' + C + ' mm cup distance is outside the ' + s.name + '\'s ' + s.C[0] + '–' + s.C[1] + ' mm range.', [x.p.id]);
              const give = s.k + C - Hh; L.hingeOverlay = give;
              if (Math.abs(hov * 25.4 - give) > (s.adj || 2) + 0.2) err('door-overlay', ltag + ': the ' + s.name + ' with a ' + C + ' mm cup distance on a ' + Hh + ' mm plate gives ' + (give >= 0 ? give + ' mm overlay' : -give + ' mm reveal') + ' (' + s.k + ' + ' + C + ' − ' + Hh + ', ±' + (s.adj || 2) + ' mm adjustment), but the door ' + (hov >= 0 ? 'overlays ' + fm(hov) : 'leaves a ' + fm(-hov) + ' reveal') + ' on its hinge edge.' + ((h => h && h.fits ? ' Bore the cup ' + h.C + ' mm from the edge and use the ' + h.H + ' mm plate.' : ' No cup distance and plate on this hinge reaches it (' + (s.k + s.C[0] - Math.max(...(s.plates || [0]))) + ' to ' + (s.k + s.C[1]) + ' mm): resize the door or choose another hinge.')(hingeSetup(s, hov * 25.4))), [x.p.id]);
            }
          } else if (s.kind === 'fixed') {
            L.cup = s.C[0]; L.plate = 0;
            const o = s.overlays.find(v => Math.abs(v - hov) <= 1 / 32 + tol);
            if (!o) err('door-overlay', ltag + ': the ' + s.name + ' comes in ' + s.overlays.map(v => fmt(v)).join(', ') + ' overlays; the door overlays ' + fmt(hov) + ' on its hinge edge.', [x.p.id]);
            else L.hingeOverlay = o * 25.4;
          }
          // the hinge-edge reveal must clear the swing (inset), and exposed reveals stay even
          const rv = hingeReveal(s, Tmm, L.cup != null ? L.cup : 3); L.minReveal = rv;
          if (style === 'inset') {
            const g = Object.values(ed).map(v => -v);
            if (g.some(v => v < 1 / 32 - tol)) err('door-fit', ltag + ': the inset door is ' + fmt(w) + ' × ' + fmt(h) + ' in a ' + fmt(W) + ' × ' + fmt(H) + ' opening; it needs a gap all round (1/16"–1/8").', [x.p.id]);
            else if (g.some(v => v > 0.1875 + tol)) warn('door-fit', ltag + ': the inset door leaves ' + g.map(v => fmt(v)).join(', ') + ' gaps; more than 3/16" reads as a mistake.', [x.p.id]);
            if (rv != null && -ed[side] * 25.4 < rv - 0.05) err('door-swing', ltag + ': a ' + fm(t) + ' inset door needs at least ' + rv + ' mm at its hinge edge to swing past the case (' + s.name + ', ' + (L.cup != null ? L.cup : 3) + ' mm cup distance); it has ' + fm(-ed[side]) + '. Widen the gap, ease the edge or bore the cup further in.', [x.p.id]);
          } else {
            for (const e of ['left', 'right', 'top', 'bottom']) {
              if (pair && ((e === 'right' && li === 0) || (e === 'left' && li === 1))) continue;
              const fe = style === 'half-overlay' && (e === 'left' || e === 'right') ? f(e) / 2 : f(e);
              if (cab === 'face-frame') { if (ed[e] > fe - 0.25 + tol) warn('door-frame-show', ltag + ': the door overlays the frame ' + fmt(ed[e]) + ' at the ' + e + ', leaving less than 1/4" of the ' + fmt(fe) + ' frame showing.', [x.p.id]); continue; }
              const rev = fe - ed[e];
              if (rev < -tol) warn('door-reveal', ltag + ': the door runs ' + fmt(-rev) + ' past the ' + e + ' edge of the case.', [x.p.id]);
              else if (rev < 1 / 32 - tol || rev > 0.1875 + tol) warn('door-reveal', ltag + ': ' + fmt(rev) + ' reveal at the ' + e + ' edge; frameless doors want 1/16"–1/8".', [x.p.id]);
            }
          }
          // pull screw: through the door, plus about 1/4"
          const pl = d.pull;
          if (pl && pl.screw) {
            const m = String(pl.screw).match(/[x×]\s*([0-9\-\/. ]+)"?\s*$/i);
            const len = m ? (() => { try { return parseLen(m[1].trim()); } catch (e) { return null; } })() : null;
            if (len != null && (len < t + 0.125 - tol || len > t + 0.5 + tol)) warn('door-pull-screw', ltag + ': a ' + fmt(len) + ' pull screw through a ' + fmt(t) + ' door; use about ' + fmt(t + 0.25) + '.', [x.p.id]);
          }
          // the cup bore: diameter and depth from the hinge sheet, inside the door
          if (s.cup) {
            const cb = cupBores.find(b => b.copies && b.copies.some(c => { const q = c.at.map(parseLen); return q[0] >= B.min[0] - 0.1 && q[0] <= B.max[0] + 0.1 && q[2] >= B.min[2] && q[2] <= B.max[2]; }));
            if (cb) {
              const bd = parseLen(cb.d) * 25.4, dp = parseLen(cb.depth) * 25.4; L.bore = { d: bd, depth: dp, id: cb.id };
              if (Math.abs(bd - s.cup) > 0.6) err('door-cup', ltag + ': the hinge cup is bored ' + Math.round(bd * 10) / 10 + ' mm; the ' + s.name + ' needs ' + s.cup + ' mm.', [x.p.id]);
              if (s.depth && (dp < s.depth - 0.6 || dp > Tmm - 2)) warn('door-cup', ltag + ': the cup is bored ' + Math.round(dp * 10) / 10 + ' mm deep; the hinge wants ' + s.depth + ' mm and at least 2 mm of door behind it.', [x.p.id]);
            }
          }
          // frame-and-panel: the panel sits in its grooves with room to move
          const cn = d.construction;
          if (cn && cn.type === 'frame-and-panel' && cn.panel != null) {
            const g = parseLen(cn.groove != null ? cn.groove : 0.375), pnl = insts(ids(cn.panel), B.min, B.max, [0.1, 0.5, 0.1])[0];
            const st = insts(ids(cn.stiles), B.min, B.max, [0.1, 0.5, 0.1]), rl = insts(ids(cn.rails), B.min, B.max, [0.1, 0.5, 0.1]);
            if (pnl && st.length >= 2 && rl.length >= 2) {
              const P2 = pnl.b, mid = ctr(B), sl = st.find(q => ctr(q.b)[0] < mid[0]), sr = st.find(q => ctr(q.b)[0] > mid[0]), rb = rl.find(q => ctr(q.b)[2] < mid[2]), rt = rl.find(q => ctr(q.b)[2] > mid[2]);
              const clearW = sl && sr ? sr.b.min[0] - sl.b.max[0] : 0, clearH = rb && rt ? rt.b.min[2] - rb.b.max[2] : 0;
              const eW = ((P2.max[0] - P2.min[0]) - clearW) / 2, eH = ((P2.max[2] - P2.min[2]) - clearH) / 2;
              L.panel = { w: P2.max[0] - P2.min[0], h: P2.max[2] - P2.min[2], engageW: eW, engageH: eH, groove: g, solid: solidWood(pnl.p.material) };
              if (eW > g + tol || eH > g + tol) err('door-panel', ltag + ': the panel runs ' + fmt(Math.max(eW, eH)) + ' into ' + fmt(g) + ' deep grooves; it cannot go in.', [pnl.p.id]);
              else if (L.panel.solid && g - eW < 1 / 16 - tol && L.panel.w > 6) warn('door-panel', ltag + ': a ' + fmt(L.panel.w) + ' wide solid panel has only ' + fmt(g - eW) + ' a side to swell; cut it to leave about 1/8" a side (less in a dry winter shop).', [pnl.p.id]);
              if (Math.min(eW, eH) < 0.25 - tol) warn('door-panel', ltag + ': the panel sits only ' + fmt(Math.min(eW, eH)) + ' in its groove and can pull out as it shrinks; aim for 1/4" or more.', [pnl.p.id]);
            }
          }
        });
        // the pair's meeting gap
        if (lv.length === 2) {
          const g = lv[1].b.min[0] - lv[0].b.max[0]; row.gap = g;
          const solid = lv.some(x => solidWood(x.p.material));
          if (g < 1 / 32 - tol) err('door-gap', tag + ': the two doors are ' + fmt(g) + ' apart; they bind. Leave 1/16"–1/8".', leafIds);
          else if (g > 0.1875 + tol || g < 1 / 16 - tol) warn('door-gap', tag + ': ' + fmt(g) + ' between the doors; 1/16"–1/8" reads as even.', leafIds);
          else if (solid && g < 5 / 32 - tol) warn('door-gap', tag + ': ' + fmt(g) + ' between solid-wood doors; they swell across their width, so shops leave about 4 mm (5/32").', leafIds);
        }
      });
      warn = warn0; err = err0;
    });
    // doors hinged back to back on one partition both open at once: twice the minimum reveal between them
    const edges = [];
    rows.forEach(r => r.leaves.forEach(L => { const x = r.opening.at[0] + (L.side === 'left' ? -L.edges.left : r.opening.w + L.edges.right); edges.push({ r, L, x }); }));
    for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) {
      const a = edges[i], b = edges[j]; if (a.L.side === b.L.side) continue;
      const [lf, rt] = a.L.side === 'left' ? [a, b] : [b, a];   // a left-hinged door's edge to the right of a right-hinged one
      const g = lf.x - rt.x, za = [lf.r.opening.at[2] - lf.L.edges.bottom, lf.r.opening.at[2] + lf.r.opening.h + lf.L.edges.top], zb = [rt.r.opening.at[2] - rt.L.edges.bottom, rt.r.opening.at[2] + rt.r.opening.h + rt.L.edges.top];
      if (g < -tol || g > 2 || Math.min(za[1], zb[1]) - Math.max(za[0], zb[0]) < 1) continue;
      const need = ((lf.L.minReveal || 0) + (rt.L.minReveal || 0)) / 25.4;
      if (g < need - 0.002) err('door-swing', lf.r.name + ' and ' + rt.r.name + ': doors hinged back to back are ' + fmt(g) + ' apart; both open at once, so they need the two minimum reveals, ' + Math.round(need * 254) / 10 + ' mm. Use a thinner door, ease the edges or move the cups.', [lf.L.id, rt.L.id]);
    }
    if (rows.some(r => r.leaves.length)) pass('doors', rows.length + ' door opening' + (rows.length === 1 ? '' : 's') + ' measured against the hinge maker\'s overlay and reveal tables.');
    return rows;
  }

  // Tall stacks in the exploded view. Auto explode lifts each part off the one it rests on, so a run of
  // thin parts stacked face to face (300 tree slats on a rod, a laminated top, a pile of shelves) climbs
  // one pad per layer and the exploded view grows many times taller than the piece, shrinking it to a
  // line. When the explode spreads the model more than 3x its own size along an axis, every simple chain
  // of 6 or more copies touching face to face along that axis, each lifted further than the one before,
  // comes off as one block: each takes the explode of the copy at the chain's resting end. Run separate()
  // afterwards. o.keep(p, I) true leaves a chain holding that copy alone (hand-set vectors). Changes each
  // instance's explode in the normalized model M and returns the chains collapsed.
  function unstack(M, o) {
    o = o || {};
    const MIN = o.min || 6, TOL = 1 / 64;
    const items = [];
    for (const p of (M && M.parts) || []) if (p.shape && p.shape.length) for (const I of p.instances || []) if (I.bbox) {
      if (!I.explode) I.explode = [0, 0, 0];
      items.push({ p, I, keep: o.keep ? !!o.keep(p, I) : false });
    }
    if (items.length < MIN) return [];
    const ext = (f) => [0, 1, 2].map(a => Math.max(...items.map(r => r.I.bbox.max[a] + f(r, a))) - Math.min(...items.map(r => r.I.bbox.min[a] + f(r, a))));
    const size = Math.max(...ext(() => 0)), spread = ext((r, a) => r.I.explode[a]);
    const chains = [];
    for (let a = 0; a < 3; a++) {
      if (spread[a] <= 3 * size) continue;
      const others = [0, 1, 2].filter(k => k !== a);
      // copies resting face to face along a, overlapping on the other two axes
      const on = (X, Y) => Math.abs(Y.I.bbox.min[a] - X.I.bbox.max[a]) <= TOL && others.every(k => Math.min(X.I.bbox.max[k], Y.I.bbox.max[k]) - Math.max(X.I.bbox.min[k], Y.I.bbox.min[k]) > TOL);
      const up = new Map(), down = new Map();
      const sorted = items.slice().sort((x, y) => x.I.bbox.min[a] - y.I.bbox.min[a]);
      for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length; j++) {
        const X = sorted[i], Y = sorted[j];
        if (Y.I.bbox.min[a] > X.I.bbox.max[a] + TOL) break;
        if (!on(X, Y)) continue;
        (up.get(X) || up.set(X, []).get(X)).push(Y);
        (down.get(Y) || down.set(Y, []).get(Y)).push(X);
      }
      // the next copy in a chain: the only one on top, which rests on nothing else, lifted the same way
      const next = (X, s) => { const u = up.get(X); if (!u || u.length !== 1) return null; const Y = u[0]; return (down.get(Y) || []).length === 1 && s * (Y.I.explode[a] - X.I.explode[a]) > TOL ? Y : null; };
      const seen = new Set();
      for (const s of [1, -1]) for (const H of sorted) {
        if (seen.has(H)) continue;
        const d = down.get(H);
        if (d && d.length === 1 && next(d[0], s) === H) continue; // not the bottom of its chain
        const run = [H];
        for (let Y = next(H, s); Y && !seen.has(Y); Y = next(Y, s)) run.push(Y);
        if (run.length < MIN || run.some(r => r.keep)) continue;
        // the resting end: the copy that moves least along a
        const base = s > 0 ? run[0] : run[run.length - 1];
        for (const r of run) { seen.add(r); r.I.explode = base.I.explode.slice(); }
        chains.push({ axis: a, parts: run.map(r => r.p.id + '#' + r.I.index) });
      }
    }
    return chains;
  }

  // Anti-collision for the exploded view. At full explode no two copies may overlap, judged on their
  // blanks (every added box, before grooves, mortises and notches are cut), so a panel can't sit
  // halfway through the rail whose groove it slid out of. Each overlapping pair is pushed apart along
  // an explode direction one of them already travels: the copy that is ahead on that line moves
  // further out (the top rail lifts above a panel rising out of the bottom rail), the shorter push
  // wins, and copies whose vector was set by hand move only when nothing else can. No move may carry a
  // copy over a third one, no copy is pushed back the way it was already pushed, and when neither copy
  // can go on along its own line they part along whichever axis clears soonest, so every overlapping
  // pair comes apart. Changes each
  // instance's explode in the normalized model M and returns the moves made.
  function separate(M, o) {
    o = o || {};
    const items = [];
    for (const p of (M && M.parts) || []) if (p.shape && p.shape.length) for (const I of p.instances || []) if (I.bbox && I.adds && I.adds.length) {
      if (!I.explode) I.explode = [0, 0, 0];
      items.push({ p, I, fixed: o.fixed ? !!o.fixed(p, I) : false, way: [0, 0, 0] });
    }
    if (items.length < 2) return [];
    const lo = [0, 1, 2].map(a => Math.min(...items.map(r => r.I.bbox.min[a]))), hi = [0, 1, 2].map(a => Math.max(...items.map(r => r.I.bbox.max[a])));
    const size = Math.max(...[0, 1, 2].map(a => hi[a] - lo[a])), mid = [0, 1, 2].map(a => (lo[a] + hi[a]) / 2);
    const gap = o.gap != null ? o.gap : Math.round(Math.min(1, Math.max(0.5, size * 0.02)) * 8) / 8;
    const TOL = 1 / 64;
    const at = r => r.I.adds.map(b => ({ min: b.min.map((v, k) => v + r.I.explode[k]), max: b.max.map((v, k) => v + r.I.explode[k]) }));
    const over = (a, b, skip) => [0, 1, 2].every(k => k === skip || Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) > TOL);
    const clash = (A, B) => { for (const a of A) for (const b of B) if (over(a, b)) return true; return false; };
    const ctr = r => [0, 1, 2].map(k => (r.I.bbox.min[k] + r.I.bbox.max[k]) / 2 + r.I.explode[k]);
    const dirOf = E => { let a = -1; for (const k of [2, 1, 0]) if (Math.abs(E[k]) > 1e-6 && (a < 0 || Math.abs(E[k]) > Math.abs(E[a]) + 1e-6)) a = k; return a < 0 ? null : { a, s: Math.sign(E[a]) }; };
    // how far X must travel along d to clear Y
    const reach = (X, Y, d) => {
      let t = 0;
      for (const a of X) for (const b of Y) if (over(a, b, d.a)) t = Math.max(t, d.s > 0 ? b.max[d.a] - a.min[d.a] : a.max[d.a] - b.min[d.a]);
      return t > 0 ? t + gap : 0;
    };
    const moves = [];
    for (let pass = 0; pass < 60; pass++) {
      let moved = false;
      for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
        const A = items[i], B = items[j];
        let bA = at(A), bB = at(B);
        if (!clash(bA, bB)) continue;
        // each copy keeps travelling the way it already explodes; one that stays put may move along
        // the other's line; when neither travels, part them along the axis they overlap least on
        const opts = [];
        for (const [X, Y, bx, by, w] of [[B, A, bB, bA, 1], [A, B, bA, bB, 1.05]]) {
          const d = dirOf(X.I.explode) || dirOf(Y.I.explode);
          if (d) opts.push([X, Y, bx, by, w, d]);
        }
        if (!opts.length) {
          let best = null;
          for (let k = 0; k < 3; k++) { const pen = Math.min(B.I.bbox.max[k], A.I.bbox.max[k]) - Math.max(B.I.bbox.min[k], A.I.bbox.min[k]); if (!best || pen < best.pen) best = { a: k, pen }; }
          const s = ctr(B)[best.a] >= ctr(A)[best.a] ? 1 : -1;
          opts.push([B, A, bB, bA, 1, { a: best.a, s }], [A, B, bA, bB, 1.05, { a: best.a, s: -s }]);
        }
        // a move may not carry a copy over or through a third one on the way (a divider lifted out of
        // the tower back's grooves must not jump the top and stand on it, looking as if it went through)
        const leaps = (X, Y, bx, d, t) => {
          const sw = bx.map(b => { const m = { min: b.min.slice(), max: b.max.slice() }; if (d.s > 0) m.max[d.a] += t; else m.min[d.a] -= t; return m; });
          for (const Z of items) { if (Z === X || Z === Y) continue; const bz = at(Z); if (clash(sw, bz) && !clash(bx, bz)) return true; }
          return false;
        };
        const choose = (list, strict) => {
          let pick = null;
          for (const [X, Y, bx, by, w, d] of list) {
            if (ctr(X)[d.a] * d.s < ctr(Y)[d.a] * d.s - 1e-6) continue; // behind: it would have to pass through
            if (X.way[d.a] === -d.s) continue; // never back the way this pass already pushed it (no see-saw)
            const t = reach(bx, by, d); if (!t) continue;
            const cost = t * w * (X.fixed ? 4 : 1);
            if (pick && cost >= pick.cost) continue;
            if (strict && leaps(X, Y, bx, d, t)) continue;
            pick = { X, d, t, cost };
          }
          return pick;
        };
        // first along the lines the copies already explode on; when each is behind the other on its own
        // line (copies exploding towards each other, or on crossing lines), or every such move would leap
        // another part, along whichever axis clears soonest. On every axis one of the two is ahead, so
        // some move always exists and the pair never stays inside each other.
        // Off its own line a copy would rather move out from the middle of the piece, so a pair of dividers spreads evenly.
        const out = (X, a, s) => (s * (ctr(X)[a] - mid[a]) > 0.5 ? 1 : 1.25);
        const any = [0, 1, 2].flatMap(a => [1, -1].flatMap(s => [[B, A, bB, bA, out(B, a, s), { a, s }], [A, B, bA, bB, 1.05 * out(A, a, s), { a, s }]]));
        const pick = choose(opts, true) || choose(any, true) || choose(opts, false) || choose(any, false);
        if (!pick) continue;
        pick.X.I.explode[pick.d.a] += pick.d.s * pick.t;
        pick.X.way[pick.d.a] = pick.d.s;
        moves.push({ part: pick.X.p.id, index: pick.X.I.index, axis: pick.d.a, by: pick.d.s * pick.t });
        moved = true;
      }
      if (!moved) break;
    }
    return moves;
  }

  const api = { openEdges, shopSweep, SHOP, STRENGTH, wood, measure, HINGES, hingeSpec, hingeReveal, hingeSetup, hingeCount, doorSize, doorChecks, drawerPockets, SLIDES, slideSpec, drawerSize, drawerChecks, measures, at3, plAxes, faces, profile, shapedAway, toLocalPt, toWorldPt, isShape, cutList, buyList, quarterName, toolsFor, fastenerLines, fastenerKey, shoppingHardware, storyMarks, cutOrder, hasGrain, storeName, expandBores, cutDepth, TOOLS, nominal, parseLen, fmt, fmtHTML, fracParts, normalize, solid, surface, check, labelClaim, textLengths, pack, layouts, lumberStats, toAABB, xformAABB, inter, vol, unstack, separate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PlanCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
