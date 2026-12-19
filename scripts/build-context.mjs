// Construiește stratul de context pentru hartă → src/ctx.json (încărcat doar la zoom):
// drumurile DN / DJ / DC și localitățile de lângă șantierele în execuție, din data/raw/context.json.
// © OpenStreetMap contributors (ODbL). Rulează: node scripts/build-context.mjs
import fs from 'fs';

const ROOT = new URL('../', import.meta.url);
const rd = f => JSON.parse(fs.readFileSync(new URL(f, ROOT), 'utf8'));
const { SEGMENTS, CITIES } = new Function(fs.readFileSync(new URL('src/data.js', ROOT), 'utf8') + '\nreturn { SEGMENTS, CITIES };')();
const GL = rd('src/geo-lots.json').lots || {};
const RAW = rd('data/raw/context.json');
const R_KM = 8;            // cât de departe de lot se păstrează drumurile
const TOL = 0.00018;       // simplificare ~15 m (pagina netezește oricum liniile)
const r4 = x => Math.round(x * 1e4) / 1e4;
const KX = 0.69 * 111.32, KY = 111.32;

// ---- zona: celule de ~1 km în jurul liniei loturilor în execuție
const CELL = 1; // km
const cell = p => Math.floor(p[0] * KX / CELL) + ':' + Math.floor(p[1] * KY / CELL);
const zone = new Set();
const NR = Math.ceil(R_KM / CELL);
for (const s of SEGMENTS.filter(s => s.status === 'c')) {
  for (const l of (GL[s.id]?.p || [s.pts.map(p => [p[1], p[0]])])) {
    for (let i = 0; i < l.length; i++) {
      const a = l[i], b = l[i + 1] || a;
      const n = Math.max(1, Math.ceil(Math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * KY) / (CELL / 2)));
      for (let t = 0; t < n; t++) {
        const p = [a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n];
        const cx = Math.floor(p[0] * KX / CELL), cy = Math.floor(p[1] * KY / CELL);
        for (let dx = -NR; dx <= NR; dx++) for (let dy = -NR; dy <= NR; dy++) if (dx * dx + dy * dy <= NR * NR) zone.add((cx + dx) + ':' + (cy + dy));
      }
    }
  }
}
const inZone = p => zone.has(cell(p));

// ---- Douglas–Peucker
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let md = 0, mi = -1;
    const [x1, y1] = pts[a], [x2, y2] = pts[b], dx = (x2 - x1) * 0.69, dy = y2 - y1, L = Math.hypot(dx, dy) || 1e-12;
    for (let i = a + 1; i < b; i++) { const d = Math.abs(dy * (pts[i][0] - x1) * 0.69 - dx * (pts[i][1] - y1)) / L; if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// ---- clasa drumului: n = național, j = județean, l = comunal/local
function cls(w) {
  const r = w.ref.toUpperCase().replace(/\s+/g, '');
  if (/^DN\d/.test(r) || /^E\d/.test(r) && /primary|trunk/.test(w.h)) return 'n';
  if (/^DJ\d/.test(r)) return 'j';
  if (/^DC\d/.test(r)) return 'l';
  return w.h === 'primary' || w.h === 'trunk' ? 'n' : w.h === 'secondary' ? 'j' : 'l';
}
const refOf = w => {
  const parts = w.ref.split(';').map(x => x.trim().replace(/\s+/g, '')).filter(Boolean);
  return parts.find(x => /^(DN|DJ|DC)\d/i.test(x)) || parts[0] || '';
};

// ---- tăiere la zonă și înlănțuire pe același ref
const pieces = [];
for (const w of RAW.ways) {
  const c = cls(w), ref = refOf(w);
  let cur = [];
  for (const p of w.g) {
    if (inZone(p)) cur.push(p);
    else { if (cur.length > 1) pieces.push({ c, ref, g: cur }); cur = []; }
  }
  if (cur.length > 1) pieces.push({ c, ref, g: cur });
}
// lipește bucățile care se continuă (capăt comun), ca liniile să fie netede și etichetele mai puține
const key = p => p[0].toFixed(5) + ',' + p[1].toFixed(5);
const groups = new Map();
for (const p of pieces) { const k = p.c + '|' + p.ref; (groups.get(k) || groups.set(k, []).get(k)).push(p); }
const chains = [];
for (const [, list] of groups) {
  const ends = new Map();
  const add = (k, i) => (ends.get(k) || ends.set(k, []).get(k)).push(i);
  list.forEach((p, i) => { add(key(p.g[0]), i); add(key(p.g[p.g.length - 1]), i); });
  const used = new Uint8Array(list.length);
  const take = k => { const c = (ends.get(k) || []).find(i => !used[i]); return c; };
  for (let i = 0; i < list.length; i++) {
    if (used[i]) continue;
    used[i] = 1; let g = list[i].g.slice();
    for (let dir = 0; dir < 2; dir++) {
      for (;;) {
        const k = key(g[g.length - 1]); const j = take(k);
        if (j == null) break;
        used[j] = 1; const h = list[j].g; g = g.concat(key(h[0]) === k ? h.slice(1) : h.slice().reverse().slice(1));
      }
      g.reverse();
    }
    chains.push({ c: list[i].c, ref: list[i].ref, g });
  }
}
const len = g => g.reduce((a, p, i) => i ? a + Math.hypot((p[0] - g[i - 1][0]) * KX, (p[1] - g[i - 1][1]) * KY) : 0, 0);
const roads = chains
  .map(ch => ({ ...ch, g: simplify(ch.g, TOL).map(p => [r4(p[0]), r4(p[1])]) }))
  .filter(ch => ch.c !== 'l' || len(ch.g) > 0.6)
  .sort((a, b) => 'ljn'.indexOf(a.c) - 'ljn'.indexOf(b.c))
  .map(ch => [ch.c, ch.ref.toUpperCase(), ch.g]);

// ---- localități: 1 = municipiu/oraș mare, 2 = oraș, 3 = sat; fără cele deja în lista principală
const big = CITIES.map(c => [c[2], c[1]]);
const near = (a, b, km) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY) < km;
const places = RAW.places
  .filter(p => inZone(p.c) && !big.some(b => near(b, p.c, 4)))
  .map(p => [p.n, r4(p.c[0]), r4(p.c[1]), p.t === 'city' ? 1 : p.t === 'town' ? 2 : 3, p.pop])
  .sort((a, b) => a[3] - b[3] || b[4] - a[4])
  .map(p => p.slice(0, 4));

const out = { v: RAW.d, r: roads, p: places };
const s = JSON.stringify(out);
fs.writeFileSync(new URL('src/ctx.json', ROOT), s);
const n = c => roads.filter(r => r[0] === c).length;
console.log(`ctx.json ${(s.length / 1024).toFixed(0)} KB · drumuri: ${n('n')} DN, ${n('j')} DJ, ${n('l')} locale · localități: ${places.length}`);
