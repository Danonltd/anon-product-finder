import { makeKey, open, json } from './data.js';
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const NOT_JEWELLERY = 'אחר';
let key, cat, meta, photo, focus, area, kind = '', finish = '', scores, job = 0, ranked = [], picked = false;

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
    const b = el('button', '', label); b.type = 'button'; b.ariaPressed = value === '';
    b.onclick = () => { set(value); for (const x of $(id).children) x.ariaPressed = x === b; if (scores) { rank(); } };
    return b;
  }));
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
  else if (m.type === 'scores' && m.id === job) {
    scores = m.scores; idle(); rank();
    if (innerWidth < 860) $('hit').scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  else if (m.type === 'failed' && m.id === job) $('status').textContent = 'הזיהוי נכשל. נסו לצלם שוב.';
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
  chips('kinds', [['כל הסוגים', ''], ...m.kinds.map(k => [k, k])], v => kind = v);
  chips('fins', [['כל הציפויים', ''], ...m.finishes], v => finish = v);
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
  photo = c; focus = null;
  c.hidden = false; $('stage').classList.remove('empty'); $('ring').hidden = true;
  $('hint').textContent = 'אם יש עוד דברים בתמונה, הקישו על הפריט כדי להתמקד בו.';
  search();
}
for (const id of ['cam', 'gal']) $(id).onchange = e => { take(e.target.files[0]); e.target.value = ''; };
addEventListener('paste', e => take([...e.clipboardData.files].find(f => f.type.startsWith('image/'))));
$('stage').ondragover = e => e.preventDefault();
$('stage').ondrop = e => { e.preventDefault(); take(e.dataTransfer.files[0]); };

function crop(cx, cy, side, size, bg = '#fff') {
  const c = new OffscreenCanvas(size, size), g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = bg; g.fillRect(0, 0, size, size); g.imageSmoothingQuality = 'high';
  // draw the whole photo scaled: Safari drops a source rectangle that leaves the picture
  const k = size / side;
  g.drawImage(photo, size / 2 - cx * k, size / 2 - cy * k, photo.width * k, photo.height * k);
  return c;
}
// Finds the item on a plain background: pixels that differ from the median edge colour. null when the background is busy.
function itemBox() {
  const w = photo.width, h = photo.height, k = 96 / Math.max(w, h), W = Math.max(8, Math.round(w * k)), H = Math.max(8, Math.round(h * k));
  const c = new OffscreenCanvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high'; g.drawImage(photo, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data, edge = [], at = (x, y) => (y * W + x) * 4;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x < 3 || y < 3 || x >= W - 3 || y >= H - 3) edge.push(at(x, y));
  const bg = [0, 1, 2].map(ch => edge.map(i => d[i + ch]).sort((a, b) => a - b)[edge.length >> 1]);
  const diff = i => Math.max(Math.abs(d[i] - bg[0]), Math.abs(d[i + 1] - bg[1]), Math.abs(d[i + 2] - bg[2]));
  const spread = edge.reduce((s, i) => s + diff(i), 0) / edge.length, cut = Math.max(14, 3 * spread), xs = [], ys = [];
  if (spread > 22) return null;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (diff(at(x, y)) > cut) { xs.push(x); ys.push(y); }
  if (xs.length < W * H * .002 || xs.length > W * H * .7) return null;
  xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
  const q = (a, p) => a[Math.min(a.length - 1, Math.round(a.length * p))], x0 = q(xs, .01), x1 = q(xs, .99), y0 = q(ys, .01), y1 = q(ys, .99);
  return { x: (x0 + x1) / 2 / k, y: (y0 + y1) / 2 / k, side: Math.min((Math.max(x1 - x0, y1 - y0) * 1.25 + 4) / k, Math.max(w, h)), bg: `rgb(${bg})` };
}
$('photo').onclick = e => {
  const r = e.target.getBoundingClientRect(), k = Math.min(r.width / photo.width, r.height / photo.height);
  const ox = (r.width - photo.width * k) / 2, oy = (r.height - photo.height * k) / 2;
  const x = (e.clientX - r.left - ox) / k, y = (e.clientY - r.top - oy) / k;
  if (x < 0 || y < 0 || x > photo.width || y > photo.height) return;
  const side = Math.min(photo.width, photo.height) * .5;
  focus = { x, y, side };
  const s = $('stage').getBoundingClientRect(), ring = $('ring');
  Object.assign(ring.style, { width: side * k + 'px', height: side * k + 'px', left: e.clientX - s.left - side * k / 2 + 'px', top: e.clientY - s.top - side * k / 2 + 'px' });
  ring.hidden = false;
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
  const s = meta.size, w = photo.width, h = photo.height, m = Math.min(w, h), M = Math.max(w, h);
  area = focus || itemBox() || { x: w / 2, y: h / 2, side: M };
  const boxes = focus ? [[focus.x, focus.y, focus.side], [focus.x, focus.y, focus.side * .6]]
    : area.bg ? [[area.x, area.y, area.side, area.bg], [w / 2, h / 2, m]]
    : [[w / 2, h / 2, M], [w / 2, h / 2, m], [w / 2, h / 2, m * .6]];
  const crops = boxes.map(([x, y, d, bg]) => crop(x, y, d, s, bg).getContext('2d').getImageData(0, 0, s, s).data);
  scores = null; $('status').textContent = 'מחפש בקטלוג…';
  worker.postMessage({ id: ++job, crops });
}
function rank() {
  const best = new Map();
  for (let i = 0; i < cat.im.length; i++) {
    const p = cat.im[i][0], k = cat.p[p].k || NOT_JEWELLERY;
    if (kind && k !== kind || finish && !cat.p[p].t.includes(finish)) continue;
    const s = scores[i], b = best.get(p);
    if (!b || s > b.s) best.set(p, { p, s, v: cat.im[i][1] });
  }
  ranked = [...best.values()].sort((a, b) => b.s - a.s).slice(0, 24);
  picked = false; $('check').hidden = true;
  render(ranked[0], ranked[0]?.s >= meta.sure ? 'sure' : 'maybe');
}
const SIZE = /^(x*s(mall|ml)?\d?|m(edium)?|x*l(arge)?|one size|[\d.,]+ ?(cm|mm|ס"מ|מ"מ)?)$/i;
const LEVEL = { sure: 'כנראה זה המוצר', maybe: 'לא בטוח, השוו לתמונה', chosen: 'נבחר ידנית' };
function render(hit, level) {
  if (!hit) { $('hit').hidden = $('more').hidden = true; $('check').hidden = false; $('check').textContent = 'אין מוצרים בסינון הזה.'; return; }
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
  const a = el('a', '', 'פתיחת כרטיס הפריט ב-Shopify'); a.href = `https://admin.shopify.com/store/danon-home/products/${p.id}`; a.target = '_blank'; a.rel = 'noopener';
  txt.append(a);
  box.replaceChildren(pic(hit.p), txt); box.hidden = false;
  const rest = ranked.filter(r => r.p !== hit.p).slice(0, 12);
  $('grid').replaceChildren(...rest.map(r => {
    const b = el('button'); b.type = 'button';
    b.append(pic(r.p), el('span', '', cat.p[r.p].t), el('small', '', cat.p[r.p].v[(r.v?.[0]) ?? 0]?.[0] || ''));
    b.onclick = () => { picked = true; $('check').hidden = true; render(r, 'chosen'); box.scrollIntoView({ block: 'start' }); };
    return b;
  }));
  $('more').hidden = !rest.length;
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
  job++; ranked = hits; picked = true; $('check').hidden = true; render(hits[0], 'chosen');
};
