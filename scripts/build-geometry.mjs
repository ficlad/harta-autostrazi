// Construiește traseele reale, simplificate, pentru hartă → src/geo-lots.json (fișier mic, încărcat separat).
// Surse: data/raw/cestrin-geo.json (CESTRIN) și data/raw/osm.json (© OpenStreetMap contributors, ODbL).
//  - lot cu corespondent direct în CESTRIN (MAP din cestrin.mjs) → traseul CESTRIN
//  - altfel: bucățile de traseu din CESTRIN / OSM (șantier, propus) care cad pe linia schematică a lotului
//  - altfel: rămâne linia schematică din src/data.js
//  - rețeaua deschisă: CESTRIN „în folosință” + autostrăzile OSM care lipsesc din CESTRIN (tronsoane noi)
// Simplificare ~110 m (Douglas–Peucker) și coordonate cu 4 zecimale, ca pagina să rămână ușoară.
import fs from 'fs';
import { MAP } from './cestrin.mjs';

const ROOT = new URL('../', import.meta.url);
const rd = f => JSON.parse(fs.readFileSync(new URL(f, ROOT), 'utf8'));
const { SEGMENTS: SEG0, OPEN: OPEN0 } = new Function(fs.readFileSync(new URL('src/data.js', ROOT), 'utf8') + '\nreturn { SEGMENTS, OPEN };')();
// tronsoane deschise recent (în OPEN cu al treilea câmp = id-ul fostului lot): traseul se calculează ca la un lot,
// apoi trece în rețeaua deschisă — până când CESTRIN / OSM le marchează ele însele ca deschise
const OPENED = OPEN0.filter(o => o[2]).map(o => ({ id: o[2], road: o[0], pts: o[1], status: 'o' }));
const SEGMENTS = SEG0.concat(OPENED);
const CES = fs.existsSync(new URL('data/raw/cestrin-geo.json', ROOT)) ? rd('data/raw/cestrin-geo.json') : [];
const OSM = fs.existsSync(new URL('data/raw/osm.json', ROOT)) ? rd('data/raw/osm.json') : [];

// --detail: varianta detaliată pentru zoom mare (src/geo-detail.json): simplificare ~8 m, ambele căi de rulare,
// bretelele nodurilor și bucăți din drumurile de care se leagă; se încarcă în pagină doar când dai zoom
const DETAIL = process.argv.includes('--detail');
const TOL = DETAIL ? 0.00007 : 0.0011;   // toleranța de simplificare, grade (~8 m / ~110 m)
const NEAR = 6;              // km: cât de departe de linia schematică poate fi traseul real
const KM = 111.32;

// ---- geometrie de bază (lon, lat)
const cosLat = 0.69; // cos(46°) — suficient pentru România
const dist = (a, b) => Math.hypot((a[0] - b[0]) * cosLat, a[1] - b[1]) * KM;
function proj(p, a, b) { // proiecția lui p pe segmentul ab: [t 0..1, distanța km]
  const ax = a[0] * cosLat, ay = a[1], bx = b[0] * cosLat, by = b[1], px = p[0] * cosLat, py = p[1];
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
  return [t, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) * KM];
}
function onLine(p, S, cum) { // poziția normalizată de-a lungul polilinie S și distanța
  let best = [0, Infinity];
  for (let i = 0; i < S.length - 1; i++) {
    const [t, d] = proj(p, S[i], S[i + 1]);
    if (d < best[1]) best = [(cum[i] + t * (cum[i + 1] - cum[i])) / cum[cum.length - 1], d];
  }
  return best;
}
const cumOf = S => S.reduce((a, p, i) => (a.push(i ? a[i - 1] + dist(S[i - 1], p) : 0), a), []);
const lenOf = P => P.reduce((s, p, i) => s + (i ? dist(P[i - 1], p) : 0), 0);
function dp(P, tol) { // Douglas–Peucker
  if (P.length < 3) return P;
  const a = P[0], b = P[P.length - 1];
  let idx = 0, max = 0;
  for (let i = 1; i < P.length - 1; i++) {
    const ax = a[0], ay = a[1], dx = b[0] - ax, dy = b[1] - ay, L = dx * dx + dy * dy;
    let t = L ? ((P[i][0] - ax) * dx + (P[i][1] - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(P[i][0] - (ax + t * dx), P[i][1] - (ay + t * dy));
    if (d > max) { max = d; idx = i; }
  }
  if (max <= tol) return [a, b];
  return dp(P.slice(0, idx + 1), tol).slice(0, -1).concat(dp(P.slice(idx), tol));
}
const RND = DETAIL ? 1e5 : 1e4;
const r4 = p => [Math.round(p[0] * RND) / RND, Math.round(p[1] * RND) / RND];
const finish = paths => paths.map(P => dp(P, TOL).map(r4)).filter(P => P.length >= 2);
const isLoop = P => P.length > 3 && dist(P[0], P[P.length - 1]) < 0.05;

// păstrează doar bucățile care cad pe linia schematică S, între capete
function clip(paths, S) {
  const cum = cumOf(S), out = [];
  for (const P of paths) {
    let cur = [];
    for (const p of P) {
      const [t, d] = onLine(p, S, cum);
      const ok = d <= NEAR && t > 0.0001 && t < 0.9999;
      if (ok) cur.push(p); else { if (cur.length > 1) out.push(cur); cur = []; }
    }
    if (cur.length > 1) out.push(cur);
  }
  return out;
}
// un obiect CESTRIN care acoperă mai multe loturi: fiecare punct merge la lotul cu linia schematică cea mai apropiată
function splitNearest(paths, id, group) {
  const segs = group.map(g => SEGMENTS.find(x => x.id === g)).filter(Boolean).map(x => ({ id: x.id, S: x.pts.map(([la, lo]) => [lo, la]) }));
  segs.forEach(x => (x.cum = cumOf(x.S)));
  const out = [];
  for (const P of paths) {
    let cur = [];
    for (const p of P) {
      let best = null, bd = Infinity;
      for (const x of segs) { const [t, d] = onLine(p, x.S, x.cum); const dd = d + (t <= 0.0001 || t >= 0.9999 ? 2 : 0); if (dd < bd) { bd = dd; best = x.id; } }
      if (best === id) cur.push(p); else { if (cur.length) { cur.push(p); out.push(cur); } cur = []; }
    }
    if (cur.length > 1) out.push(cur);
  }
  return out.filter(P => P.length > 1);
}
// elimină a doua cale de rulare (bucăți aproape suprapuse peste altele deja păstrate)
function dedupe(paths, kept = []) {
  const out = [], ref = kept.slice();
  for (const P of paths.slice().sort((a, b) => lenOf(b) - lenOf(a))) {
    const sample = P.filter((_, i) => i % Math.max(1, Math.floor(P.length / 8)) === 0);
    const near = sample.filter(p => ref.some(R => R.some((q, i) => i && proj(p, R[i - 1], q)[1] < 0.15))).length;
    if (near < sample.length * 0.6) { out.push(P); ref.push(P); }
  }
  return out;
}
// lipește bucățile aceluiași lot: capetele apropiate (≤ GAP km) se unesc, ca traseul să fie continuu, nu „pe bucăți”
const GAP = 2;
let stitched = 0;
function stitch(paths, S) {
  // ordonează bucățile de-a lungul liniei lotului, le orientează în același sens și le înșiră fără întoarceri
  const cum = cumOf(S);
  const items = paths.map(P => { let ts = P.map(p => onLine(p, S, cum)[0]); if (ts[ts.length - 1] < ts[0]) { P = P.slice().reverse(); ts = ts.slice().reverse(); } return { P, ts }; })
    .sort((a, b) => a.ts[0] - b.ts[0]);
  const out = []; let cur = null, curT = -1;
  for (const { P, ts } of items) {
    if (cur) {
      let k = 0; while (k < P.length && ts[k] <= curT) k++;          // fără să ne întoarcem peste ce e deja desenat
      const rest = P.slice(k); if (rest.length === 0) continue;
      if (dist(cur[cur.length - 1], rest[0]) <= GAP) { cur.push(...rest); curT = Math.max(curT, ts[ts.length - 1]); stitched++; continue; }
      out.push(cur);
    }
    cur = P.slice(); curT = ts[ts.length - 1];
  }
  if (cur) out.push(cur);
  return out.filter(P => P.length > 1);
}
function ends(paths, S) {
  const cum = cumOf(S); let lo = [2, null], hi = [-1, null];
  for (const P of paths) for (const p of P) { const [t] = onLine(p, S, cum); if (t < lo[0]) lo = [t, p]; if (t > hi[0]) hi = [t, p]; }
  return lo[1] && hi[1] ? [[lo[1][1], lo[1][0]], [hi[1][1], hi[1][0]]] : null;
}

// ---- surse
const cesById = Object.fromEntries(CES.map(f => [f.a.objectid, f]));
const cesOpen = CES.filter(f => /FOLOSINTA/.test(f.a.categorie_drum || '')).flatMap(f => f.paths).filter(P => !isLoop(P));
const cesOther = CES.filter(f => !/FOLOSINTA/.test(f.a.categorie_drum || '') && !/NODURI/.test((f.a.indicativ_drum || '') + (f.a.sectorul || ''))).flatMap(f => f.paths).filter(P => !isLoop(P) && !(lenOf(P) > 8 && dp(P, TOL).length <= 2));
const osmCons = OSM.filter(w => w.t.highway === 'construction');
const osmProp = OSM.filter(w => w.t.highway === 'proposed');
// o cale OSM cu ref (ex. „A7”) se folosește doar pentru loturile aceleiași autostrăzi
const refOk = (w, road) => { const r = (w.t.ref || '').toUpperCase().replace(/\s/g, ''); if (!r) return true; const R = road.toUpperCase(); return r.split(';').some(x => x === R || x === R.replace('DEX', 'DX') || x.replace('DX', 'DEX') === R); };
// căile fără ref: la autostrăzi doar cele de clasă autostradă (altfel intră drumuri de legătură, variante ocolitoare)
// la drumurile expres, căile fără ref intră doar dacă drumul nu are deloc căi cu ref în OSM (altfel prindem alte DEx-uri vecine)
const hasRef = road => OSM.some(w => w.t.ref && refOk(w, road));
const forRoad = (ways, road) => ways.filter(w => refOk(w, road) && (w.t.ref || (/^DEX/i.test(road) && !hasRef(road)) || (w.t.construction || w.t.proposed) === 'motorway')).map(w => w.g);
const osmOpen = OSM.filter(w => w.t.highway === 'motorway' || w.t.highway === 'trunk').map(w => w.g);
const direct = {};
for (const [oid, [ids]] of Object.entries(MAP)) for (const id of ids) (direct[id] ||= []).push(+oid);

const lots = {}, stat = { cestrin: 0, osm: 0, schematic: 0 };
// lot deschis doar parțial: câmpul open (linie schematică [lat, lon]) marchează porțiunea deschisă, care trece în rețeaua deschisă
const partOpen = [];
function splitOn(paths, O, near = 1.2) {
  const cum = cumOf(O), inn = [], out = [];
  for (const P of paths) {
    let cur = [], st = null;
    for (const p of P) {
      const [t, d] = onLine(p, O, cum), k = d <= near && t > 0.0001 && t < 0.9999;
      if (st !== null && k !== st) { cur.push(p); (st ? inn : out).push(cur); cur = []; }
      cur.push(p); st = k;
    }
    if (cur.length > 1) (st ? inn : out).push(cur);
  }
  return [inn.filter(P => P.length > 1), out.filter(P => P.length > 1)];
}
for (const s of SEGMENTS) {
  const S = s.pts.map(([la, lo]) => [lo, la]);
  const want = lenOf(S);
  let got = null, src = '';
  // 1) CESTRIN direct (un obiect = un lot; dacă obiectul acoperă mai multe loturi, se taie pe schema lotului)
  const ids = direct[s.id] || [];
  const dpaths = ids.flatMap(o => (cesById[o] ? cesById[o].paths : [])).filter(P => !isLoop(P));
  if (dpaths.length) {
    const shared = ids.some(o => MAP[o][0].length > 1);
    const c = shared ? splitNearest(dpaths, s.id, ids.flatMap(o => MAP[o][0])) : dpaths;
    const L = c.reduce((a, P) => a + lenOf(P), 0), V = c.reduce((a, P) => a + P.length, 0);
    const placeholder = L > 8 && c.every(P => dp(P, TOL).length <= 2); // linie dreaptă trasă provizoriu, nu traseul real
    if (L > 0.3 * want && !placeholder) { got = c; src = 'cestrin'; }
  }
  // 2) OSM șantier, 3) alte trasee CESTRIN (licitație, pregătire), 4) OSM propus
  // OSM: șantier + propus împreună (unde lipsește șantierul, completează traseul propus)
  const cons = forRoad(osmCons, s.road), prop = forRoad(osmProp, s.road);
  const consCov = clip(cons, S).reduce((a, P) => a + lenOf(P), 0);
  // drum doar propus, dar desenat complet în OSM cu ref-ul lui (ex. DEx5A): OSM are și bretelele nodurilor, deci îl preferăm
  const propCov = prop.length ? clip(prop.filter(P => P), S).reduce((a, P) => a + lenOf(P), 0) : 0;
  const osmFirst = consCov >= 0.3 * want || (s.status === 't' && osmProp.some(w => w.t.ref && refOk(w, s.road)) && propCov >= 1.4 * want);
  const groups = osmFirst ? [[cons.concat(prop), 'osm'], [cesOther, 'cestrin']] : [[cesOther, 'cestrin'], [cons.concat(prop), 'osm']];
  for (const [group, name] of groups) {
    if (got) break;
    const cl = clip(group, S), c = dedupe(cl);
    if (c.reduce((a, P) => a + lenOf(P), 0) >= 0.5 * want) { got = DETAIL ? cl : c; src = name; }
  }
  if (!got) { stat.schematic++; continue; }
  let paths = DETAIL ? finish(got) : finish(stitch(dedupe(got), S));
  if (s.open) { const [a, b] = splitOn(paths, s.open.map(([la, lo]) => [lo, la])); partOpen.push(...a); paths = b; }
  if (!paths.length) { stat.schematic++; continue; }
  stat[src]++;
  lots[s.id] = { p: paths, e: ends(paths, S), s: src };
}

// rețeaua deschisă: CESTRIN + autostrăzile OSM noi (care nu se suprapun cu CESTRIN sau cu loturile)
const openedPaths = [];
for (const o of OPENED) if (lots[o.id]) { openedPaths.push(...lots[o.id].p); delete lots[o.id]; }
openedPaths.push(...partOpen);
const lotPaths = Object.values(lots).flatMap(l => l.p);
let open, extra;
if (DETAIL) {
  // detaliat: autostrăzile din OSM (ambele căi), apoi CESTRIN doar unde OSM lipsește
  const overlaps = (P, ref) => { const sm = P.filter((_, i) => i % Math.max(1, Math.floor(P.length / 8)) === 0); return sm.filter(p => ref.some(R => R.some((q, i) => i && proj(p, R[i - 1], q)[1] < 0.15))).length >= sm.length * 0.6; };
  open = finish(osmOpen.filter(P => !overlaps(P, lotPaths)));
  extra = finish(dedupe(cesOpen, open.concat(lotPaths)));
  open = open.concat(extra, dedupe(openedPaths, open));
} else {
  open = finish(dedupe(cesOpen));
  extra = finish(dedupe(osmOpen.filter(P => lenOf(P) > 0.3), open.concat(lotPaths)));
  open = open.concat(extra, dedupe(openedPaths, open.concat(extra)));
}

// ---- racorduri: fiecare lot e decupat separat, așa că între loturi vecine (sau între un lot și autostrada în care
// se leagă) pot rămâne goluri de câțiva km. Capătul lotului se leagă de cel mai apropiat capăt de lot / traseu
// (≤ JOIN km), urmând traseul real din surse acolo unde există, altfel în linie dreaptă.
const JOIN = 5, TOUCH = 0.08;
const allSrc = CES.flatMap(f => f.paths).concat(OSM.map(w => w.g)).filter(P => !isLoop(P));
function nearestOn(p, paths) { // cel mai apropiat punct de pe trasee: [distanța km, punctul]
  let best = [Infinity, null];
  for (const P of paths) for (let i = 1; i < P.length; i++) {
    const a = P[i - 1], b = P[i], [t, d] = proj(p, a, b);
    if (d < best[0]) best = [d, [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]];
  }
  return best;
}
function fill(p, q) { // traseul real dintre p și q, dacă vreo sursă îl acoperă
  const D = dist(p, q); let best = null, bestCov = 0.4;
  for (const P of allSrc) {
    let run = [];
    const flush = () => {
      if (run.length > 1) {
        const ts = run.map(x => proj(x, p, q)[0]), cov = Math.max(...ts) - Math.min(...ts);
        if (cov > bestCov) { bestCov = cov; best = run.slice(); }
      }
      run = [];
    };
    for (const x of P) { if (dist(p, x) + dist(x, q) <= D * 1.12 + 0.25) run.push(x); else flush(); }
    flush();
  }
  if (!best) return [p, q];
  if (proj(best[0], p, q)[0] > proj(best[best.length - 1], p, q)[0]) best.reverse();
  // fără întoarceri: doar punctele care înaintează de la p spre q (altfel apare un „cârlig” la capătul lotului)
  const ax = p[0] * cosLat, ay = p[1], dx = q[0] * cosLat - ax, dy = q[1] - ay, L2 = dx * dx + dy * dy || 1;
  const tRaw = x => ((x[0] * cosLat - ax) * dx + (x[1] - ay) * dy) / L2;
  const mid = []; let last = 0.02;
  for (const x of best) { const t = tRaw(x); if (t > last && t < 0.98) { mid.push(x); last = t; } }
  return [p, ...mid, q];
}
const lotIds = Object.keys(lots), fixed = new Set(), stat2 = { joined: 0, filled: 0 };
const ll = e => [e[1], e[0]], la = p => [p[1], p[0]];
for (const id of lotIds) {
  const L = lots[id]; if (!L.e) continue;
  for (const k of [0, 1]) {
    if (fixed.has(id + k)) continue;
    const p = ll(L.e[k]);
    const others = lotIds.filter(o => o !== id);
    const [dPath, qPath] = nearestOn(p, others.flatMap(o => lots[o].p).concat(open));
    if (dPath <= TOUCH || dPath > JOIN) continue;
    // de preferat capătul unui lot vecin, dacă e aproape cât cel mai apropiat traseu
    let tgt = qPath, pair = null, dEnd = Infinity;
    for (const o of others) if (lots[o].e) for (const j of [0, 1]) {
      const d = dist(p, ll(lots[o].e[j]));
      if (d < dEnd) { dEnd = d; pair = [o, j]; }
    }
    if (pair && dEnd <= Math.min(JOIN, dPath + 1.5)) { tgt = ll(lots[pair[0]].e[pair[1]]); fixed.add(pair[0] + pair[1]); }
    if (dist(ll(L.e[1 - k]), tgt) < dist(p, tgt)) continue;   // ținta e de partea celuilalt capăt al lotului
    const B = fill(p, tgt);
    if (B.length > 2) stat2.filled++;
    L.p.push(dp(B, TOL).map(r4));
    L.e[k] = la(r4(tgt));
    fixed.add(id + k); stat2.joined++;
  }
}

// ---- noduri rutiere (bretele): un punct per nod, cu drumurile de care se leagă; pe hartă apar doar la zoom
const ramps = [], roadsNear = [];
const JN = fs.existsSync(new URL('data/raw/junctions.json', ROOT)) ? rd('data/raw/junctions.json') : null;
const junc = [];
if (JN) {
  const kind = t => t.highway === 'construction' ? 'c' : t.highway === 'proposed' ? 'p' : 'o';
  const isMain = t => { const h = t.highway === 'construction' ? t.construction : t.highway === 'proposed' ? t.proposed : t.highway; return h === 'motorway' || (h === 'trunk' && (t.motorroad === 'yes' || t.highway !== h)); };
  const roadCls = t => t.highway === 'construction' ? t.construction : t.highway === 'proposed' ? t.proposed : t.highway;
  // componente conexe de bretele (au noduri comune)
  const par = JN.links.map((_, i) => i), find = i => par[i] === i ? i : (par[i] = find(par[i]));
  const byNode = new Map();
  JN.links.forEach((l, i) => l.n.forEach(n => { if (byNode.has(n)) par[find(i)] = find(byNode.get(n)); else byNode.set(n, i); }));
  const comps = new Map();
  JN.links.forEach((l, i) => { const r = find(i); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(l); });
  const roadsAt = new Map(); // nod → drumuri (non-bretea) care trec prin el
  for (const r of JN.roads) for (const n of r.n) { if (!roadsAt.has(n)) roadsAt.set(n, []); roadsAt.get(n).push(r.t); }
  const roadObjAt = new Map(); for (const r of JN.roads) for (const n of r.n) { if (!roadObjAt.has(n)) roadObjAt.set(n, []); roadObjAt.get(n).push(r); }
  const exitAt = new Map(JN.exits.map(e => [e.id, e]));
  const net = lotPaths.concat(open);
  let raw = [];
  for (const ls of comps.values()) {
    const nodes = new Set(ls.flatMap(l => l.n));
    const touch = [...nodes].flatMap(n => roadsAt.get(n) || []);
    const mains = touch.filter(isMain), others = touch.filter(t => !isMain(t));
    if (!mains.length) continue;                         // bretele care nu țin de o autostradă / drum expres
    const pts = ls.flatMap(l => l.g), c = [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
    if (nearestOn(c, net)[0] > 1.5) continue;           // doar pe traseele de pe hartă
    const ex = [...nodes].map(n => exitAt.get(n)).find(Boolean);
    const refs = new Set(), names = new Set(), mrefs = new Set(mains.map(t => (t.ref || '').split(';')[0]).filter(Boolean));
    // autostradă fără ref în OSM (ex. A7 în șantier, cu numele „Lot 1”): o recunoaștem după lotul de pe hartă cel mai apropiat
    if (mains.some(t => !t.ref)) {
      for (const [id, l] of Object.entries(lots)) {
        const sg = SEGMENTS.find(x => x.id === id);
        if (sg && !mrefs.has(sg.road) && nearestOn(c, l.p)[0] < 0.6) mrefs.add(sg.road);
      }
    }
    for (const t of others) {
      const cls = roadCls(t);
      if (!/^(trunk|primary|secondary|tertiary|unclassified|residential|road)$/.test(cls || '')) continue;
      if (t.ref) t.ref.split(';').forEach(r => refs.add(r.trim())); else if (t.name) names.add(t.name);
    }
    for (const l of ls) if (l.t.dref) l.t.dref.split(';').forEach(r => { r = r.trim(); if (r && !mrefs.has(r)) refs.add(r); });
    // doar bretele care duc spre un drum (nu parcări / spații de servicii)
    const realRoad = others.some(t => /^(trunk|primary|secondary|tertiary|unclassified|residential|road|living_street)$/.test(roadCls(t) || ''));
    const service = others.some(t => /^(rest_area|services)$/.test(roadCls(t) || ''));
    // nod între două autostrăzi desenat în OSM fără legătură la cealaltă (ex. DEx5A propus la A7 în șantier):
    // îl recunoaștem după un lot al altui drum care trece la mai puțin de 0,8 km
    if (!realRoad && !service && mrefs.size === 1 && !refs.size) {
      for (const [id, l] of Object.entries(lots)) {
        const sg = SEGMENTS.find(x => x.id === id);
        if (sg && !mrefs.has(sg.road) && nearestOn(c, l.p)[0] < 0.8) mrefs.add(sg.road);
      }
    }
    if (!realRoad && mrefs.size < 2 && !refs.size) continue;
    const st = ls.some(l => kind(l.t) === 'o') ? 'o' : ls.some(l => kind(l.t) === 'c') ? 'c' : 'p';
    const rset = new Set([...nodes].flatMap(n => roadObjAt.get(n) || []).filter(r => !isMain(r.t)));
    raw.push({ c, refs, names, mrefs, name: ex && ex.name && ex.name.split(/[,;]/)[0].trim(), st, n: pts.length, ls: ls.slice(), rs: [...rset] });
  }
  // un nod rutier poate avea mai multe grupuri de bretele separate (ex. romb): le unim dacă sunt foarte apropiate
  raw.sort((a, b) => b.n - a.n);
  const merged = [];
  for (const r of raw) {
    const m = merged.find(x => dist(x.c, r.c) < 1.2);
    if (m) { m.ls.push(...r.ls); m.rs.push(...r.rs); r.refs.forEach(x => m.refs.add(x)); r.names.forEach(x => m.names.add(x)); r.mrefs.forEach(x => m.mrefs.add(x)); m.name ||= r.name; if (r.st === 'o') m.st = 'o'; }
    else merged.push(r);
  }
  for (const m of merged) {
    // nod între autostrăzi: le numim pe toate; altfel drumurile naționale/județene întâi, apoi numele străzilor
    const sortRef = a => [...a].sort((x, y) => (/^A/.test(y) - /^A/.test(x)) || (/^DN/.test(y) - /^DN/.test(x)) || x.localeCompare(y, 'ro', { numeric: true }));
    const roads = m.mrefs.size > 1 ? sortRef(m.mrefs) : sortRef(m.refs).slice(0, 3);
    for (let i = roads.length - 1; i >= 0; i--) if (roads.some(r => r !== roads[i] && r.endsWith(roads[i]))) roads.splice(i, 1); // „DNCB / CB” → „DNCB”
    if (!roads.length && m.names.size) roads.push([...m.names][0]);
    if (m.name && m.name.split(/[\s/-]+/).every(w => /^[A-Z]{1,3}\d+[A-Z]?$/.test(w))) m.name = '';  // numele ieșirii e doar „A3 A7”
    const label = [m.name, roads.join(' / ')].filter(Boolean).join(' · ') || 'nod rutier';
    junc.push([...r4(m.c), label, m.st]);
  }
  if (DETAIL) {
    // schița nodului: bretelele și drumurile legate, tăiate la ~1 km în jurul nodului
    for (const m of merged) {
      for (const l of m.ls) { const P = finish([l.g])[0]; if (P) ramps.push([kind(l.t), P]); }
      const nn = new Set(m.rs.flatMap(r => r.nn || []));
      const extra2 = nn.size ? (JN.roads2 || []).filter(r => r.n.some(x => nn.has(x))) : [];
      for (const r of new Set(m.rs.concat(extra2))) {
        if (!r.g || r.g.length < 2) continue;
        let cur = [];
        const flush = () => { if (cur.length > 1) { const P = finish([cur])[0]; if (P) roadsNear.push([kind(r.t), P]); } cur = []; };
        for (const p of r.g) { if (dist(p, m.c) <= 1.0) cur.push(p); else flush(); }
        flush();
      }
    }
  }
}

const out = DETAIL
  ? { v: new Date().toISOString().slice(0, 10), lots: Object.fromEntries(Object.entries(lots).map(([id, l]) => [id, { p: l.p }])), open, rp: ramps, rd: roadsNear }
  : { v: new Date().toISOString().slice(0, 10), lots, open, j: junc };
const txt = JSON.stringify(out);
fs.writeFileSync(new URL(DETAIL ? 'src/geo-detail.json' : 'src/geo-lots.json', ROOT), txt);
console.log(`Noduri rutiere: ${junc.length}. Bucăți lipite: ${stitched}. Racorduri: ${stat2.joined} (${stat2.filled} pe traseul real). Trasee: ${stat.cestrin} din CESTRIN, ${stat.osm} din OSM, ${stat.schematic} schematice; rețea deschisă ${open.length} bucăți (+${extra.length} din OSM). ${Math.round(txt.length / 1024)} KB`);
