import { makeKey, open, json } from './data.js';
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
let key, cat, meta, photo, focus, kind = '', finish = '', traits, scores, job = 0, ranked = [], nearest = [], round = 0;

// ---------- catalogue ----------
// product: {id, t: name, k: type, v: [[sku, variant name]], }   image row: [product index, [variant indexes shown in it]]
const sheets = new Map();   // sheet number -> promise of a blob: address, decrypted on first use
function sheet(i) {
  const n = Math.floor(i / meta.perSheet);
  if (!sheets.has(n)) {
    const got = open(`s/${n}.bin`, key).then(b => URL.createObjectURL(new Blob([b], { type: 'image/webp' })));
    got.catch(() => sheets.delete(n));
    sheets.set(n, got);
  }
  return sheets.get(n);
}
function pic(i) {
  const d = el('div', 'pic'), n = i % meta.perSheet, g = meta.grid;
  sheet(i).then(u => { d.style.backgroundImage = `url(${u})`; }, () => {});
  d.style.backgroundSize = `${g * 100}%`;
  d.style.backgroundPosition = `${(n % g) / (g - 1) * 100}% ${Math.floor(n / g) / (g - 1) * 100}%`;
  d.role = 'img'; d.ariaLabel = cat.p[i].t;
  return d;
}

function chips(id, items, set) {
  $(id).replaceChildren(...items.map(([label, value]) => {
    const b = el('button', '', label); b.type = 'button'; b.dataset.v = value;
    b.onclick = () => { set(value); press(id, value); if (scores) rank(); };
    return b;
  }));
}
const press = (id, value) => { for (const b of $(id).children) b.ariaPressed = b.dataset.v === String(value); };

// ---------- the steps shown while a photo is being identified ----------
const STEPS = { item: 'איתור הפריט בתמונה', kind: 'סוג', finish: 'ציפוי', stone: 'אבנים', match: 'השוואה לקטלוג' };
function steps(state) { // state: step -> text once it is done
  let next = true;
  $('steps').replaceChildren(...Object.entries(STEPS).map(([k, label]) => {
    const li = el('li', k in state ? 'done' : next ? 'now' : '');
    if (!(k in state)) next = false;
    li.append(el('span', '', label), el('b', state[k]?.unsure ? 'low' : '', state[k]?.text ?? ''));
    return li;
  }));
  $('steps').hidden = false;
}
let state = {};
// A trait is stated only when the reading is certain enough; otherwise the likely options are named and nothing is filtered.
function read(name, names) {
  const p = traits[name], order = p.map((_, i) => i).sort((a, b) => p[b] - p[a]);
  if (p[order[0]] >= meta.certain[name]) return { i: order[0], text: names[order[0]] };
  const near = order.filter((i, n) => n < 2 && p[i] > .12);
  return { unsure: true, text: `לא ודאי${near.length > 1 ? `, ${near.map(i => names[i]).join(' או ')}` : `, אולי ${names[order[0]]}`}` };
}
const worker = new Worker('worker.js', { type: 'module' });
worker.onmessage = ({ data: m }) => {
  if (m.type === 'progress') {
    $('bar').hidden = false;
    const pc = Math.min(100, m.got / m.total * 100);
    $('bar').firstChild.style.width = pc + '%';
    $('status').textContent = `מכין את הזיהוי במכשיר הזה, ${Math.round(pc)}%. בפעם הראשונה זה לוקח יותר זמן.`;
  } else if (m.type === 'ready') { $('bar').hidden = true; idle(); }
  else if (m.type === 'error') { $('bar').hidden = true; $('status').textContent = 'טעינת הזיהוי נכשלה. רעננו את הדף ונסו שוב.'; }
  else if (m.id !== job) return;
  else if (m.type === 'item') { state.item = { text: 'נמצא' }; ring(m.box); steps(state); }
  else if (m.type === 'traits') {
    traits = m;
    state.kind = read('kind', meta.kinds); state.finish = read('finish', meta.finishes); state.stone = read('stone', meta.stones);
    kind = state.kind.i ?? ''; finish = state.finish.i ?? '';
    steps(state);
  } else if (m.type === 'scores') {
    scores = m.scores; rank();
  } else if (m.type === 'close') {
    if (m.turn !== round) return;
    const first = !state.match;
    state.match = { text: `${cat.p.length.toLocaleString('he')} מוצרים` }; steps(state);
    press('kinds', kind); press('fins', finish); $('fix').hidden = false;
    idle(); settle(m.close);
    if (first && innerWidth < 860) $('steps').scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  else if (m.type === 'failed') $('status').textContent = 'הזיהוי נכשל. נסו לצלם שוב.';
};
const idle = () => { if (cat) $('status').textContent = `${cat.p.length.toLocaleString('he')} מוצרים בקטלוג, מעודכן ל-${meta.date}`; };

// ---------- password ----------
// It can also arrive in the link after #, which the browser never sends to the server.
const SAVED = 'danon-finder-pass';
const saved = () => { try { return localStorage.getItem(SAVED); } catch { return null; } };
const remember = p => { try { p ? localStorage.setItem(SAVED, p) : localStorage.removeItem(SAVED); } catch {} };
async function unlock(pass) {
  const k = await makeKey(pass);
  let m;
  try { m = json(await open('meta.bin', k)); } catch (e) { if (e.name === 'OperationError') return false; throw e; }
  key = k; remember(pass); worker.postMessage({ key });
  return [m, json(await open('catalog.bin', k))];
}
const loaded = (async () => {
  const link = decodeURIComponent(location.hash.slice(1));
  if (link) history.replaceState(null, '', location.pathname);
  for (const p of [link, saved()]) if (p) { const r = await unlock(p).catch(() => null); if (r) return r; }
  $('status').textContent = 'לצוותי דנון בלבד';
  $('gate').hidden = false; $('app').hidden = true;
  return new Promise(done => {
    $('gate').onsubmit = async e => {
      e.preventDefault();
      const b = $('enter'), msg = $('wrong'); b.disabled = true; msg.textContent = 'בודק…';
      try {
        const r = await unlock($('pass').value);
        if (r) { $('gate').hidden = true; $('app').hidden = false; done(r); } else msg.textContent = 'הסיסמה לא נכונה.';
      } catch { msg.textContent = 'אין חיבור לאינטרנט. נסו שוב.'; }
      b.disabled = false;
    };
  });
})().then(([m, c]) => {
  meta = m; cat = c;
  let file = -1, at = 0;
  cat.at = c.im.map(([p, , count]) => { const f = Math.floor(p / m.perSheet); if (f !== file) { file = f; at = 0; } at += count; return at - count; });
  chips('kinds', [['כל הסוגים', ''], ...m.kinds.map((k, i) => [k, i])], v => kind = v);
  chips('fins', [['כל הציפויים', ''], ...m.finishes.map((k, i) => [k, i])], v => finish = v);
  $('note').textContent = `הכלי מזהה רק מוצרים שיש להם תמונה ב-Shopify. ${m.noImage} מוצרים פעילים בלי תמונה לא נכללים.`;
});

// ---------- photo ----------
async function take(file) {
  if (!file) return;
  try { show(await createImageBitmap(file, { imageOrientation: 'from-image' })); }
  catch { $('status').textContent = 'אי אפשר לקרוא את התמונה הזו. נסו תמונת JPG או PNG.'; }
}
function show(src) {
  const w = src.width, h = src.height, k = Math.min(1, 1400 / Math.max(w, h));
  const c = $('photo');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d', { willReadFrequently: true }).drawImage(src, 0, 0, c.width, c.height);
  photo = c; focus = null; kind = finish = '';
  c.hidden = false; $('stage').classList.remove('empty'); $('ring').hidden = true;
  $('hint').textContent = 'אם יש עוד דברים בתמונה, הקישו על הפריט כדי להתמקד בו.';
  search();
}
for (const id of ['cam', 'gal']) $(id).onchange = e => { take(e.target.files[0]); e.target.value = ''; };
addEventListener('paste', e => take([...e.clipboardData.files].find(f => f.type.startsWith('image/'))));
$('stage').ondragover = e => e.preventDefault();
$('stage').ondrop = e => { e.preventDefault(); take(e.dataTransfer.files[0]); };

function ring({ x, y, side }) { // frame around the item, in the size the photo is shown
  const r = $('photo').getBoundingClientRect(), s = $('stage').getBoundingClientRect(), k = Math.min(r.width / photo.width, r.height / photo.height);
  const left = r.left - s.left + (r.width - photo.width * k) / 2, top = r.top - s.top + (r.height - photo.height * k) / 2;
  Object.assign($('ring').style, { width: side * k + 'px', height: side * k + 'px', left: left + (x - side / 2) * k + 'px', top: top + (y - side / 2) * k + 'px' });
  $('ring').hidden = false;
}
$('photo').onclick = e => {
  const r = e.target.getBoundingClientRect(), k = Math.min(r.width / photo.width, r.height / photo.height);
  const ox = (r.width - photo.width * k) / 2, oy = (r.height - photo.height * k) / 2;
  const x = (e.clientX - r.left - ox) / k, y = (e.clientY - r.top - oy) / k;
  if (x < 0 || y < 0 || x > photo.width || y > photo.height) return;
  const side = Math.min(photo.width, photo.height) * .5;
  focus = { x, y, side }; ring(focus);
  search();
};
addEventListener('resize', () => { $('ring').hidden = true; });

// computers have no camera app behind the file input, so there the picture picker is the main button
if (matchMedia('(pointer:fine)').matches) {
  document.querySelector('label[for=cam]').hidden = true;
  document.querySelector('label[for=gal]').classList.add('main');
  $('hint').textContent = 'צלמו בטלפון, או בחרו, גררו או הדביקו כאן תמונה של פריט אחד.';
}

// ---------- matching ----------
async function search() {
  await loaded;
  const id = ++job;
  scores = traits = null; state = {}; steps(state);
  $('fix').hidden = $('hit').hidden = $('family').hidden = $('more').hidden = $('check').hidden = true;
  $('status').textContent = 'מזהה את הפריט…';
  const image = await createImageBitmap(photo);
  if (id === job) worker.postMessage({ id, photo: image, focus }, [image]);
}
// Two rounds: the whole picture picks the nearest candidates, then their details are compared one by one.
function rank() {
  const turn = ++round, rows = [], lean = (p, i, weight) => weight * Math.max(-4, Math.log(p[i] + 1e-9));
  for (let i = 0; i < cat.im.length; i++) {
    const n = cat.im[i][0], p = cat.p[n], k = meta.kinds.indexOf(p.k);
    if (kind !== '' && k !== kind || finish !== '' && p.f.length && !p.f.includes(finish)) continue;
    let s = scores[i];
    if (kind === '') s += lean(traits.kind, k, meta.lean.kind);
    if (finish === '' && p.f.length) s += Math.max(...p.f.map(f => lean(traits.finish, f, meta.lean.finish)));
    rows.push([i, s]);
  }
  rows.sort((a, b) => b[1] - a[1]);
  nearest = rows.slice(0, 200);
  const ask = nearest.slice(0, meta.near).filter(([i]) => cat.im[i][2]).map(([i]) => [i, Math.floor(cat.im[i][0] / meta.perSheet), cat.at[i], cat.im[i][2]]);
  worker.postMessage({ id: job, turn, rows: ask });
}
function settle(close) {
  const near = new Map(close), usual = close.reduce((a, c) => a + c[1], 0) / (close.length || 1), best = new Map(), first = list => list.reduce((a, b) => b[1] > a[1] ? b : a, [-1, -9])[0];
  nearest.forEach(([i, s], n) => {
    s += n < meta.near ? meta.detail * (near.get(i) ?? usual) : -3;
    const p = cat.im[i][0], b = best.get(p);
    if (!b || s > b.s) best.set(p, { p, s, v: cat.im[i][1] });
  });
  ranked = [...best.values()].sort((a, b) => b.s - a.s).slice(0, 24);
  const [a, b] = ranked, same = a && cat.im[first(nearest)]?.[0] === a.p && cat.im[first(close)]?.[0] === a.p;
  $('check').hidden = true;
  render(a, same && a.s - (b?.s ?? -1) >= meta.sure ? 'sure' : 'maybe');
}
const SIZE = /^(x*s(mall|ml)?\d?|m(edium)?|x*l(arge)?|one size|[\d.,]+ ?(cm|mm|ס"מ|מ"מ)?)$/i;
const LEVEL = { sure: 'כנראה זה המוצר', maybe: 'לא בטוח, השוו לתמונה', chosen: 'נבחר ידנית' };
function render(hit, level) {
  if (!hit) { $('hit').hidden = $('more').hidden = $('family').hidden = true; $('check').hidden = false; $('check').textContent = 'אין מוצרים בסינון הזה.'; return; }
  const p = cat.p[hit.p], box = $('hit'), txt = el('div', 'txt');
  txt.append(el('div', 'lvl' + (level === 'maybe' ? ' low' : ''), LEVEL[level]), el('h2', '', p.t));
  // a picture hangs on one size only, so mark every size of the same colour
  const colour = i => p.v[i][1].split('/').map(x => x.trim().toLowerCase()).filter(x => !SIZE.test(x)).join('/');
  const shown = hit.v?.length ? new Set(hit.v.map(colour)) : null;
  const seen = shown && new Set(p.v.map((v, i) => i).filter(i => shown.has(colour(i)))), sized = p.v.some(v => v[1].split('/').some(x => SIZE.test(x.trim())));
  const order = p.v.map((v, i) => i).sort((a, b) => (seen?.has(b) || 0) - (seen?.has(a) || 0));
  if (p.v.length > 1) txt.append(el('p', '', (seen && seen.size < p.v.length ? 'למוצר כמה SKU. המודגשים תואמים לצבע שבתמונה.' : 'למוצר כמה SKU.') + (sized ? ' הצילום לא מזהה מידה, בחרו אותה לפי הפריט.' : '')));
  for (const i of order) {
    const [sku, name] = p.v[i], row = el('div', 'sku' + (seen?.has(i) && seen.size < p.v.length ? ' on' : ''));
    row.append(el('b', '', sku || 'אין SKU בכרטיס'));
    if (name) row.append(el('span', '', name));
    if (sku) {
      const b = el('button', '', 'העתק'); b.type = 'button';
      b.onclick = async () => { try { await navigator.clipboard.writeText(sku); b.textContent = 'הועתק'; } catch { b.textContent = 'סמנו והעתיקו'; } setTimeout(() => b.textContent = 'העתק', 1500); };
      row.append(b);
    }
    txt.append(row);
  }
  const a = el('a', '', 'פתיחת כרטיס הפריט ב-Shopify'); a.href = admin(p.id); a.target = '_blank'; a.rel = 'noopener';
  txt.append(a);
  // the same design with other stones or finish: a photo often cannot settle it, so the choice is one tap
  const kin = p.n && level !== 'chosen' ? cat.p.map((_, i) => i).filter(i => i !== hit.p && cat.p[i].n === p.n && cat.p[i].k === p.k).sort((a, b) => alike(b, p) - alike(a, p)).slice(0, 4) : [];
  if (kin.length) { const g = el('div', 'grid kin'); g.append(...kin.map(i => card(i, null))); txt.append(el('h3', '', 'אותו דגם בצבע אחר? הקישו לבחירה'), g); }
  box.replaceChildren(pic(hit.p), txt); box.hidden = false;
  const rest = ranked.filter(r => r.p !== hit.p).slice(0, 12);
  $('grid').replaceChildren(...rest.map(r => card(r.p, r.v)));
  $('more').hidden = !rest.length;
  family(hit.p);
}
// Every product that carries the same English name, in all types, finishes and colours, also those without a picture.
function family(i) {
  const name = cat.p[i].n, same = name ? cat.p.map((p, k) => k).filter(k => cat.p[k].n === name) : [], plain = name ? cat.x.filter(x => x[3] === name) : [];
  $('family').hidden = same.length + plain.length < 2;
  if ($('family').hidden) return;
  $('famname').replaceChildren('משפחת ', el('bdi', '', cat.names[name]), el('small', '', `${same.length + plain.length} מוצרים`));
  $('fam').replaceChildren(...[...meta.kinds].sort((a, b) => (b === cat.p[i].k) - (a === cat.p[i].k)).flatMap(kindName => {
    const own = same.filter(k => cat.p[k].k === kindName), bare = plain.filter(x => x[4] === kindName);
    if (!own.length && !bare.length) return [];
    const grid = el('div', 'grid');
    grid.append(...own.map(k => {
      const b = card(k, null); b.type = 'button';
      if (k === i) { b.className = 'on'; b.ariaCurrent = 'true'; }
      return b;
    }), ...bare.map(([t, sku, id]) => {
      const a = el('a', 'bare'); a.href = admin(id); a.target = '_blank'; a.rel = 'noopener';
      a.append(el('div', 'pic none', 'אין תמונה'), el('span', '', t), el('small', '', sku)); return a;
    }));
    return [el('h3', '', kindName), grid];
  }));
}
const alike = (i, p) => cat.p[i].f.some(f => p.f.includes(f)) ? 1 : 0;   // same finish first
const admin = id => `https://admin.shopify.com/store/danon-home/products/${id}`;
function card(p, v) {
  const b = el('button'); b.type = 'button';
  b.append(pic(p), el('span', '', cat.p[p].t), el('small', '', cat.p[p].v[v?.[0] ?? 0]?.[0] || ''));
  b.onclick = () => { $('check').hidden = true; render({ p, v }, 'chosen'); $('hit').scrollIntoView({ block: 'start' }); };
  return b;
}

// ---------- text lookup ----------
$('find').onsubmit = e => e.preventDefault();
$('q').oninput = async e => {
  await loaded;
  const q = e.target.value.trim().toLowerCase(); if (q.length < 2) return;
  const hits = [];
  for (let i = 0; i < cat.p.length && hits.length < 13; i++) {
    const p = cat.p[i], v = p.v.findIndex(x => (x[0] || '').toLowerCase().includes(q));
    if (v >= 0 || p.t.toLowerCase().includes(q)) hits.push({ p: i, v: v >= 0 ? [v] : null });
  }
  if (!hits.length) { $('note').textContent = 'לא נמצא מוצר עם תמונה שמתאים לחיפוש.'; return; }
  job++; ranked = hits; scores = null; $('steps').hidden = $('fix').hidden = true; $('check').hidden = true; render(hits[0], 'chosen');
};
