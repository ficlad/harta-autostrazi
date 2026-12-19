// Descarcă din OpenStreetMap (Overpass) contextul din jurul șantierelor în execuție:
//  - drumurile naționale, județene și comunale (primary/trunk, secondary, tertiary, unclassified cu ref)
//  - localitățile (oraș, municipiu, sat)
// pe o rază de RAD m în jurul fiecărui lot cu stadiul „în execuție”. © OpenStreetMap contributors (ODbL)
// Scrie data/raw/context.json. Rulează: node scripts/fetch-context.mjs (din GitHub Actions; Overpass nu e accesibil peste tot)
import fs from 'fs';

const ROOT = new URL('../', import.meta.url);
const rd = f => JSON.parse(fs.readFileSync(new URL(f, ROOT), 'utf8'));
const { SEGMENTS } = new Function(fs.readFileSync(new URL('src/data.js', ROOT), 'utf8') + '\nreturn { SEGMENTS };')();
const GL = rd('src/geo-lots.json').lots || {};
const RAD = 9000;
const r5 = x => Math.round(x * 1e5) / 1e5;

// linia fiecărui lot, rărită la ~1,5 km (Overpass primește o polilinie pentru „around”)
function lotLines(s) {
  const lines = GL[s.id]?.p || [s.pts.map(p => [p[1], p[0]])];
  return lines.map(l => {
    const out = [l[0]];
    for (const p of l) { const q = out[out.length - 1]; if (Math.hypot((p[0] - q[0]) * 0.69, p[1] - q[1]) > 0.014) out.push(p); }
    if (out[out.length - 1] !== l[l.length - 1]) out.push(l[l.length - 1]);
    return out;
  });
}
const around = line => `around:${RAD},${line.map(p => `${p[1].toFixed(4)},${p[0].toFixed(4)}`).join(',')}`;

const EPS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function overpass(q) {
  let last;
  for (let i = 0; i < 6; i++) {
    const ep = EPS[i % EPS.length];
    try {
      const r = await fetch(ep, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'harta-autostrazi (github.com/ficlad/harta-autostrazi)' } });
      if (!r.ok) throw new Error(ep + ' ' + r.status);
      return await r.json();
    } catch (e) { last = e; console.log('Overpass eșuat:', e.message); await sleep(8000 * (i + 1)); }
  }
  throw last;
}

const lots = SEGMENTS.filter(s => s.status === 'c');
const ways = new Map(), places = new Map();
const BATCH = 4;
for (let i = 0; i < lots.length; i += BATCH) {
  const part = lots.slice(i, i + BATCH);
  const st = part.flatMap(lotLines).filter(l => l.length > 1).map(l => {
    const a = around(l);
    return `way["highway"~"^(trunk|primary|secondary|tertiary)$"](${a});
way["highway"="unclassified"]["ref"](${a});
node["place"~"^(city|town|village)$"](${a});`;
  }).join('\n');
  const q = `[out:json][timeout:180];\n(\n${st}\n);\nout tags geom qt;`;
  const j = await overpass(q);
  for (const e of j.elements) {
    if (e.type === 'way' && e.geometry && !ways.has(e.id)) {
      const t = e.tags || {};
      if (t.motorroad === 'yes' && t.highway === 'trunk') continue; // drumurile expres sunt deja pe hartă
      ways.set(e.id, { h: t.highway, ref: t.ref || '', n: t.name || '', g: e.geometry.map(p => [r5(p.lon), r5(p.lat)]) });
    } else if (e.type === 'node' && e.tags?.name && !places.has(e.id)) {
      places.set(e.id, { n: e.tags.name, t: e.tags.place, pop: +e.tags.population || 0, c: [r5(e.lon), r5(e.lat)] });
    }
  }
  console.log(`loturi ${i + 1}-${i + part.length}/${lots.length}: ${ways.size} drumuri, ${places.size} localități`);
  await sleep(3000);
}
fs.writeFileSync(new URL('data/raw/context.json', ROOT), JSON.stringify({ d: new Date().toISOString().slice(0, 10), ways: [...ways.values()], places: [...places.values()] }));
console.log('Gata:', ways.size, 'drumuri,', places.size, 'localități');
