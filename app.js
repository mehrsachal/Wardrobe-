/* Wardrobe — runs entirely in your browser.
   Photos, renders and details are kept on this device (IndexedDB).
   Your OpenRouter key is kept in this browser's localStorage only. */
(() => {
'use strict';

const CATS = ['Shirts','T-shirts','Kurta & shalwar kameez','Waistcoats','Trousers','Jeans','Shorts','Jackets & coats','Sweaters & hoodies','Suits','Uniform','Sportswear','Nightwear','Shoes','Accessories','Other'];
const SEAS = ['All year','Summer','Winter','Spring & autumn'];
const CONS = ['Good','New','Worn','Damaged'];
const DECS = ['Keep','Donate','Repair','Undecided'];
const API = 'https://openrouter.ai/api/v1';
const DEF = { rmodel: 'google/gemini-3.1-flash-lite-image', tmodel: 'google/gemini-3.1-flash-lite', auto: true };
// Models OpenRouter no longer serves, mapped to their replacement.
const RETIRED = { 'google/gemini-2.5-flash': DEF.tmodel, 'google/gemini-2.5-flash-lite': DEF.tmodel };
const $ = id => document.getElementById(id);

// ---------- settings ----------
const LS = {
  get(k, d) { try { const v = localStorage.getItem('wardrobe.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('wardrobe.' + k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { localStorage.removeItem('wardrobe.' + k); } catch (e) {} }
};
const cfg = () => ({ key: LS.get('key', ''), rmodel: LS.get('rmodel', DEF.rmodel) || DEF.rmodel, tmodel: (t => RETIRED[t] || t)(LS.get('tmodel', DEF.tmodel) || DEF.tmodel), auto: LS.get('auto', DEF.auto) });

// ---------- IndexedDB ----------
let dbp = null;
function idb() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open('wardrobe', 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('items', { keyPath: 'id' }); d.createObjectStore('blobs'); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await idb();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    let out; const r = fn(s); if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
const putItem = it => tx('items', 'readwrite', s => s.put(it));
const delItem = id => tx('items', 'readwrite', s => s.delete(id));
const allItems = () => tx('items', 'readonly', s => s.getAll());
// Images are stored as raw bytes, because some iPhones refuse to keep Blob objects in IndexedDB.
async function putBlob(k, b) { const buf = await new Response(b).arrayBuffer(); return tx('blobs', 'readwrite', s => s.put({ t: b.type || 'image/jpeg', buf }, k)); }
async function getBlob(k) { const r = await tx('blobs', 'readonly', s => s.get(k)); if (!r) return null; if (r instanceof Blob) return r; if (r.buf) return new Blob([r.buf], { type: r.t || 'image/jpeg' }); return null; }
const delBlob = k => tx('blobs', 'readwrite', s => s.delete(k));

// ---------- state ----------
let items = [], cat = 'All', dec = 'All', favOnly = false, current = null, showOrig = false, vDec = 'Undecided';
const urls = new Map(); // blob key -> object URL
const urlWait = new Map();
async function urlFor(key) {
  if (!key) return '';
  if (urls.has(key)) return urls.get(key);
  if (urlWait.has(key)) return urlWait.get(key);
  const p = (async () => {
    let b = null; try { b = await getBlob(key); } catch (e) {}
    if (!b) b = await Cloud.fetchBlob(key);
    if (!b) return '';
    const u = URL.createObjectURL(b); urls.set(key, u); return u;
  })();
  urlWait.set(key, p); try { return await p; } finally { urlWait.delete(key); }
}
function dropUrl(key) { const u = urls.get(key); if (u) { URL.revokeObjectURL(u); urls.delete(key); } }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
function warn(t) { $('warn').hidden = !t; $('warn').textContent = t || ''; }
async function save(it, fromCloud) { if (!fromCloud) it.updated = Date.now(); const i = items.findIndex(x => x.id === it.id); if (i >= 0) items[i] = it; else items.unshift(it); await putItem(it); render(); if (!fromCloud) Cloud.queueItem(it.id); }

// ---------- grid ----------
const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 8 3.4 4.5 7 4.5c2 0 3.7 1.2 5 3 1.3-1.8 3-3 5-3 3.6 0 5.6 3.5 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"/></svg>';
const STAT = { reading: 'Reading…', rendering: 'Making render…', queued: 'Waiting…', error: 'Needs a retry' };
function chips() {
  const cc = {}, dc = {};
  items.forEach(i => { cc[i.category] = (cc[i.category] || 0) + 1; dc[i.decision] = (dc[i.decision] || 0) + 1; });
  const nf = items.filter(i => i.fav).length;
  $('catRow').innerHTML = `<button class="chip favchip" data-fav aria-pressed="${favOnly}">${HEART}Favourites · ${nf}</button>` + ['All', ...CATS.filter(c => cc[c])].map(c => `<button class="chip" data-c="${esc(c)}" aria-pressed="${c === cat}">${esc(c)}${c === 'All' ? '' : ' · ' + cc[c]}</button>`).join('');
  $('decRow').innerHTML = ['All', ...DECS].map(d => `<button class="chip" data-d="${d}" aria-pressed="${d === dec}">${d === 'All' ? 'Any decision' : d}${dc[d] ? ' · ' + dc[d] : ''}</button>`).join('');
  $('stats').innerHTML = [['Pieces', items.length], ['Keep', dc.Keep || 0], ['Donate', dc.Donate || 0], ['Undecided', dc.Undecided || 0]].map(([l, v]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join('');
}
let renderTick = 0;
async function render() {
  const tick = ++renderTick;
  chips();
  const q = $('q').value.trim().toLowerCase();
  const list = items.filter(i => (!favOnly || i.fav) && (cat === 'All' || i.category === cat) && (dec === 'All' || i.decision === dec) && (!q || [i.item, i.colour, i.location, i.notes, i.category].join(' ').toLowerCase().includes(q)));
  updRenderAll();
  if (!items.length) { $('count').textContent = ''; $('grid').innerHTML = `<div class="empty" style="grid-column:1/-1"><b>Nothing here yet</b>Tap Start snapping and photograph your clothes one after another.${cfg().key ? '' : '<br><br>Add your OpenRouter key in Settings (⚙︎) so AI can fill in the details and make renders.'}</div>`; return; }
  $('count').textContent = list.length === items.length ? `${items.length} pieces` : `Showing ${list.length} of ${items.length}`;
  const pics = await Promise.all(list.map(i => urlFor(i.renderKey || i.photoKey)));
  if (tick !== renderTick) return;
  $('grid').innerHTML = list.map((i, n) => `<button class="item" data-id="${esc(i.id)}"><div class="ph">${pics[n] ? `<img class="${i.renderKey ? 'render' : ''}" loading="lazy" alt="" src="${esc(pics[n])}">` : 'No photo'}${STAT[i.status] ? `<span class="busy">${STAT[i.status]}</span>` : ''}<span class="fav" role="button" tabindex="0" data-fav="${esc(i.id)}" aria-label="Favourite" aria-pressed="${!!i.fav}">${HEART}</span></div><div class="meta"><b>${esc(i.item || 'Unnamed piece')}</b><small>${esc([i.category, i.colour].filter(Boolean).join(' · '))}</small><span class="tag t-${esc(i.decision)}">${esc(i.decision)}</span></div></button>`).join('') || `<div class="empty" style="grid-column:1/-1">${favOnly && !items.some(i => i.fav) ? '<b>No favourites yet</b>Tap the heart on any piece to add it here.' : 'Nothing matches these filters.'}</div>`;
}
$('catRow').onclick = e => { if (e.target.closest('[data-fav]')) { favOnly = !favOnly; render(); return; } const b = e.target.closest('[data-c]'); if (b) { cat = b.dataset.c; render(); } };
async function toggleFav(id) { const it = items.find(i => i.id === id); if (!it) return; const x = { ...it, fav: !it.fav }; if (current && current.id === id) { current = { ...current, fav: x.fav }; favBtn(); } await save(x); }
function favBtn() { const b = $('vFav'); if (!b || !current) return; b.setAttribute('aria-pressed', !!current.fav); b.setAttribute('aria-label', current.fav ? 'Remove from favourites' : 'Add to favourites'); }
$('decRow').onclick = e => { const b = e.target.closest('[data-d]'); if (b) { dec = b.dataset.d; render(); } };
$('q').oninput = () => render();
$('grid').onkeydown = e => { const f = e.target.closest('.fav'); if (f && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); toggleFav(f.dataset.fav); } };
$('grid').onclick = e => { const f = e.target.closest('.fav'); if (f) { e.stopPropagation(); toggleFav(f.dataset.fav); return; } const b = e.target.closest('.item'); if (b) openView(b.dataset.id); };

// ---------- images ----------
function loadImg(blob) { return new Promise((res, rej) => { const u = URL.createObjectURL(blob), im = new Image(); im.onload = () => res(im); im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('img')); }; im.src = u; }); }
function shrink(src, w, h, max, q) { const s = Math.min(1, max / Math.max(w, h)); const c = document.createElement('canvas'); c.width = Math.round(w * s); c.height = Math.round(h * s); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); return new Promise(r => c.toBlob(b => r(b), 'image/jpeg', q)); }
const toDataUrl = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
function b64ToBlob(b64, type) { const bin = atob(b64), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type }); }

// ---------- OpenRouter ----------
class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
async function call(path, body) {
  const { key } = cfg();
  if (!key) throw new ApiError('Add your OpenRouter key in Settings first.', 0);
  let r;
  try {
    r = await fetch(API + path, { method: 'POST', headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json', 'X-Title': 'Wardrobe' }, body: JSON.stringify(body) });
  } catch (e) { throw new ApiError('Could not reach OpenRouter. Check your connection.', 0); }
  let j = null; try { j = await r.json(); } catch (e) {}
  if (!r.ok) {
    const m = j && j.error && (j.error.message || j.error);
    if (r.status === 401) throw new ApiError('OpenRouter did not accept your key. Check it in Settings.', 401);
    if (r.status === 402) throw new ApiError('Your OpenRouter credit has run out. Add credit at openrouter.ai.', 402);
    if (r.status === 429) throw new ApiError('OpenRouter is busy or your limit was reached. Try again in a minute.', 429);
    throw new ApiError('OpenRouter error: ' + (typeof m === 'string' ? m : r.status), r.status);
  }
  return j;
}
const pick = (v, list, d) => list.includes(v) ? v : d;
const DETAILS = `You are cataloguing a man's wardrobe in Pakistan from one photo of a piece of clothing. Look at the main garment or item.
Reply with only a JSON object, no other text:
{"item":"short name, 2-5 words, e.g. Navy cotton polo shirt","category":one of ${JSON.stringify(CATS)},"colour":"main colour(s)","season":one of ${JSON.stringify(SEAS)},"condition":one of ${JSON.stringify(CONS)},"notes":"one short useful detail such as fabric, pattern or brand if visible, else empty","suggest":one of ["Keep","Donate","Repair"] based on visible wear and how wearable it looks,"reason":"under 10 words, why"}
If you cannot see any clothing, use "item":"Unclear photo" and "category":"Other".`;
// Sends a chat request to the details model. If that model is gone from OpenRouter, tries the default one.
async function chat(content, extra) {
  const body = m => ({ model: m, messages: [{ role: 'user', content }], temperature: 0.3, max_tokens: 3000, reasoning: { effort: 'minimal' }, ...extra });
  let j;
  try { j = await call('/chat/completions', body(cfg().tmodel)); }
  catch (e) { if (cfg().tmodel === DEF.tmodel || ![400, 404].includes(e.status)) throw e; j = await call('/chat/completions', body(DEF.tmodel)); }
  const msg = j && j.choices && j.choices[0] && j.choices[0].message || {};
  const t = msg.content;
  const text = Array.isArray(t) ? t.map(p => p.text || '').join('') : String(t || '');
  const links = (msg.annotations || []).filter(a => a && a.type === 'url_citation' && a.url_citation && /^https:\/\//.test(a.url_citation.url || '')).map(a => ({ url: a.url_citation.url, title: a.url_citation.title || '' }));
  return { text, links };
}
function parseJson(text) { const m = text.match(/\{[\s\S]*\}/); if (!m) throw new ApiError('The AI gave no usable answer. Try again.', 0); try { return JSON.parse(m[0]); } catch (e) { throw new ApiError('The AI answer was cut off. Try again.', 0); } }
async function readDetails(blob) {
  const img = await toDataUrl(blob);
  const { text } = await chat([{ type: 'text', text: DETAILS }, { type: 'image_url', image_url: { url: img } }], { temperature: 0.2 });
  const r = parseJson(text);
  return { item: String(r.item || '').slice(0, 60), category: pick(r.category, CATS, 'Other'), colour: String(r.colour || '').slice(0, 40), season: pick(r.season, SEAS, 'All year'), condition: pick(r.condition, CONS, 'Good'), notes: String(r.notes || '').slice(0, 120), aiSuggest: pick(r.suggest, ['Keep', 'Donate', 'Repair'], ''), aiReason: String(r.reason || '').slice(0, 80) };
}
function renderPrompt(it) {
  return `Turn this photo into a professional online-shop product photo of the same garment${it.item ? ' (' + it.item + ')' : ''}. Keep the exact same item: same colours, fabric, pattern, prints, logos, badges, buttons, zips and pockets. Remove the background, hangers, hands, creases and clutter. Show it neatly laid flat or on an invisible mannequin, front view, centred, on a plain pure white studio background with soft even lighting and a gentle shadow. Square image. No text, no watermark, no model.`;
}
async function makeRender(it) {
  const photo = (await getBlob(it.photoKey)) || (await Cloud.fetchBlob(it.photoKey));
  const img = await toDataUrl(photo);
  const j = await call('/images', { model: cfg().rmodel, prompt: renderPrompt(it), input_references: [{ type: 'image_url', image_url: { url: img } }], aspect_ratio: '1:1' });
  return imgFromResp(j);
}
async function imgFromResp(j) {
  const d = j && j.data && j.data[0];
  if (!d) throw new ApiError('The picture model gave no picture.', 0);
  if (d.b64_json) return b64ToBlob(d.b64_json, d.media_type || 'image/png');
  if (d.url && /^https:\/\//.test(d.url)) { const r = await fetch(d.url); if (r.ok) return await r.blob(); }
  if (d.url && /^data:image\//.test(d.url)) { const [h, b] = d.url.split(','); return b64ToBlob(b, h.slice(5, h.indexOf(';'))); }
  throw new ApiError('The render could not be downloaded.', 0);
}

// ---------- pipeline ----------
const queue = []; let running = 0;
function enqueue(id, render) { if (!queue.some(q => q.id === id)) queue.push({ id, render }); pump(); }
function pump() { while (running < 2 && queue.length) { running++; const j = queue.shift(); work(j).finally(() => { running--; pump(); }); } }
async function work({ id, render: doRender }) {
  let it = items.find(i => i.id === id); if (!it) return;
  const c = cfg(); let problem = '';
  if (!c.key) { it = { ...it, status: '' }; await save(it); warn('Saved on this phone. Add your OpenRouter key in Settings for AI details and renders.'); return; }
  if (!it.read || !it.item) {
    it = { ...it, status: 'reading' }; await save(it); stripSet(id, 'Reading');
    try {
      const f = await readDetails((await getBlob(it.photoKey)) || (await Cloud.fetchBlob(it.photoKey)));
      const cur = items.find(i => i.id === id);
      // fill only what is still empty or default, so your own edits stay
      it = { ...cur, read: true, item: cur.item || f.item, category: cur.category && cur.category !== 'Other' ? cur.category : f.category, colour: cur.colour || f.colour, season: cur.season && cur.season !== 'All year' ? cur.season : f.season, condition: cur.condition && cur.condition !== 'Good' ? cur.condition : f.condition, notes: cur.notes || f.notes, aiSuggest: f.aiSuggest, aiReason: f.aiReason };
    }
    catch (e) { problem = e.message; it = { ...items.find(i => i.id === id) }; }
    if (!items.find(i => i.id === id)) return;
  }
  if (doRender && !it.renderKey) {
    it = { ...it, status: 'rendering' }; await save(it); stripSet(id, 'Render');
    try { const b = await makeRender(it); const k = 'r_' + id + '_' + Date.now().toString(36); await putBlob(k, b); dropUrl(k); Cloud.queueBlob(k); it = { ...items.find(i => i.id === id), renderKey: k }; stripThumb(id, b); }
    catch (e) { problem = problem || e.message; it = { ...items.find(i => i.id === id) }; }
    if (!it.id) return;
  }
  it.status = problem ? 'error' : ''; it.error = problem;
  await save(it); stripSet(id, problem ? '!' : '✓');
  if (problem) { $('capMsg').textContent = problem; warn(problem); }
  if (current && current.id === id && $('viewSheet').classList.contains('open')) { current = it; showPic(); $('vMsg').textContent = problem; }
}
async function addPhoto(blob) {
  const id = newId(), k = 'p_' + id;
  try { await putBlob(k, blob); } catch (e) { $('capMsg').textContent = 'This phone could not save the photo. Check that it has free space and you are not in private browsing.'; return; }
  Cloud.queueBlob(k);
  const it = { id, photoKey: k, renderKey: '', item: '', category: 'Other', colour: '', season: 'All year', condition: 'Good', decision: 'Undecided', location: $('spot').value.trim(), notes: '', aiSuggest: '', aiReason: '', status: 'queued', added: Date.now(), read: false };
  await save(it);
  round++; $('capCount').textContent = `${round} saved this round`; stripAdd(id, blob);
  enqueue(id, cfg().auto);
}

// ---------- capture ----------
let stream = null, round = 0;
function stripAdd(id, b) { const d = document.createElement('div'); d.dataset.id = id; const im = document.createElement('img'); im.alt = ''; im.src = URL.createObjectURL(b); const i = document.createElement('i'); i.textContent = '…'; d.append(im, i); $('strip').prepend(d); }
function stripSet(id, t) { const i = document.querySelector(`#strip [data-id="${id}"] i`); if (i) i.textContent = t; }
function stripThumb(id, b) { const im = document.querySelector(`#strip [data-id="${id}"] img`); if (im) im.src = URL.createObjectURL(b); }
async function openCap() {
  $('cap').classList.add('open'); document.body.style.overflow = 'hidden'; round = 0; $('capCount').textContent = '0 saved this round'; $('capMsg').textContent = cfg().key ? '' : 'No OpenRouter key yet, so photos will save without AI details or renders.';
  $('fb').hidden = true; $('shutter').hidden = true; $('vid').hidden = true;
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('none');
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1920 } }, audio: false });
    $('vid').srcObject = stream; $('vid').hidden = false; $('shutter').hidden = false; await $('vid').play().catch(() => {});
  } catch (e) {
    $('fbTxt').textContent = 'The live camera is not available, so tap below to open your camera. Each photo saves by itself, then tap again for the next.';
    $('fb').hidden = false;
  }
}
function closeCap() { if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } $('vid').srcObject = null; $('cap').classList.remove('open'); document.body.style.overflow = ''; $('strip').innerHTML = ''; }
$('capBtn').onclick = openCap; $('capDone').onclick = closeCap;
$('shutter').onclick = async () => {
  const v = $('vid'); if (!v.videoWidth) return;
  $('flash').classList.add('on'); requestAnimationFrame(() => requestAnimationFrame(() => $('flash').classList.remove('on')));
  addPhoto(await shrink(v, v.videoWidth, v.videoHeight, 1600, .88));
};
async function fromFiles(files) {
  for (const f of files) {
    try { const im = await loadImg(f); const b = await shrink(im, im.naturalWidth, im.naturalHeight, 1600, .88); URL.revokeObjectURL(im.src); await addPhoto(b); }
    catch (e) { $('capMsg').textContent = 'One photo could not be opened and was skipped.'; }
  }
}
['snapFile', 'manyFile', 'manyFile2'].forEach(id => { $(id).onchange = e => { fromFiles([...e.target.files]); e.target.value = ''; }; });

// ---------- detail ----------
const opt = a => a.map(v => `<option>${esc(v)}</option>`).join('');
$('v_cat').innerHTML = opt(CATS); $('v_sea').innerHTML = opt(SEAS); $('v_con').innerHTML = opt(CONS);
function seg(el, val, set) { el.innerHTML = DECS.map(d => `<button type="button" data-d="${d}" aria-pressed="${d === val}">${d}</button>`).join(''); el.onclick = e => { const b = e.target.closest('button'); if (!b) return; set(b.dataset.d); [...el.children].forEach(c => c.setAttribute('aria-pressed', c === b)); }; }
function openS(id) { $(id).classList.add('open'); document.body.style.overflow = 'hidden'; }
function closeS(el) { el.classList.remove('open'); if (!document.querySelector('.sheet.open,.cap.open,.dec.open')) document.body.style.overflow = ''; }
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => closeS(b.closest('.sheet')));
document.querySelectorAll('.sheet').forEach(s => s.addEventListener('click', e => { if (e.target === s) closeS(s); }));
async function showPic() {
  const c = current; if (!c) return; const im = $('vImg');
  const k = !showOrig && c.renderKey ? c.renderKey : c.photoKey;
  im.src = await urlFor(k); im.classList.toggle('render', k === c.renderKey);
  $('vSwap').hidden = !c.renderKey; $('vSwap').textContent = showOrig ? 'Show render' : 'Show original photo';
  $('dlRender').hidden = !c.renderKey; $('vRender').textContent = c.renderKey ? 'Make a new render' : 'Make a render';
}
function openView(id) {
  current = items.find(i => i.id === id); if (!current) return;
  showOrig = false; showPic();
  $('vTitle').textContent = current.item || 'Unnamed piece'; favBtn();
  vDec = current.decision || 'Undecided'; seg($('v_dec'), vDec, d => { vDec = d; saveView(); });
  $('v_item').value = current.item || ''; $('v_cat').value = current.category || 'Other'; $('v_col').value = current.colour || ''; $('v_sea').value = current.season || 'All year'; $('v_con').value = current.condition || 'Good'; $('v_loc').value = current.location || ''; $('v_note').value = current.notes || '';
  $('vMsg').textContent = current.status === 'error' ? current.error || '' : (STAT[current.status] || '');
  $('delConfirm').hidden = true; $('delBtn').hidden = false;
  openS('viewSheet');
}
async function saveView() {
  if (!current) return;
  const it = { ...current, decision: vDec, item: $('v_item').value.trim(), category: $('v_cat').value, colour: $('v_col').value.trim(), season: $('v_sea').value, condition: $('v_con').value, location: $('v_loc').value.trim(), notes: $('v_note').value.trim() };
  current = it; await save(it); $('vTitle').textContent = it.item || 'Unnamed piece'; $('vMsg').textContent = 'Saved.';
}
$('vForm').onsubmit = e => { e.preventDefault(); saveView(); };
$('vFav').onclick = () => { if (current) toggleFav(current.id); };
$('vSwap').onclick = () => { showOrig = !showOrig; showPic(); };
$('vRender').onclick = async () => {
  if (!current) return; if (!cfg().key) { $('vMsg').textContent = 'Add your OpenRouter key in Settings first.'; return; }
  const it = { ...current, renderKey: '', status: 'queued' };
  if (current.renderKey) { await delBlob(current.renderKey); dropUrl(current.renderKey); Cloud.removeBlobs([current.renderKey]); }
  current = it; await save(it); $('vMsg').textContent = 'Making a render… about 4 US cents.'; enqueue(it.id, true);
};
async function download(key, name) {
  const b = (await getBlob(key)) || (await Cloud.fetchBlob(key)); if (!b) return;
  const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const fname = (it, kind, b) => `${(it.item || 'piece').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 50) || 'piece'}-${kind}.${/png/.test(b && b.type || '') ? 'png' : 'jpg'}`;
$('dlOrig').onclick = async () => { if (current) download(current.photoKey, fname(current, 'original', await getBlob(current.photoKey))); };
$('dlRender').onclick = async () => { if (current && current.renderKey) download(current.renderKey, fname(current, 'render', await getBlob(current.renderKey))); };
$('delBtn').onclick = () => { $('delConfirm').hidden = false; $('delBtn').hidden = true; };
$('delNo').onclick = () => { $('delConfirm').hidden = true; $('delBtn').hidden = false; };
$('delYes').onclick = async () => {
  const it = current; if (!it) return;
  await delItem(it.id); await delBlob(it.photoKey); dropUrl(it.photoKey); if (it.renderKey) { await delBlob(it.renderKey); dropUrl(it.renderKey); }
  Cloud.removeItem(it);
  items = items.filter(i => i.id !== it.id); current = null; closeS($('viewSheet')); render();
};

// ---------- decide ----------
let dq = [], dHist = [];
function openDec() { dq = items.filter(i => i.decision === 'Undecided' && !['reading', 'rendering', 'queued'].includes(i.status)).map(i => i.id); dHist = []; $('dec').classList.add('open'); document.body.style.overflow = 'hidden'; drawDec(); }
function closeDec() { $('dec').classList.remove('open'); if (!document.querySelector('.sheet.open,.cap.open')) document.body.style.overflow = ''; }
$('decBtn').onclick = openDec; $('decDone').onclick = closeDec;
const decItem = () => { while (dq.length && !items.find(i => i.id === dq[0])) dq.shift(); return items.find(i => i.id === dq[0]); };
async function drawDec() {
  $('decUndo').hidden = !dHist.length;
  const it = decItem(), st = $('dstage');
  if (!it) { $('decCount').textContent = 'All sorted'; $('dbtns').hidden = true; $('dhint').hidden = true; st.innerHTML = `<div class="ddone"><b>Nothing left to decide</b>${dHist.length ? `You sorted ${dHist.length} piece${dHist.length > 1 ? 's' : ''}.` : 'Every piece already has a decision.'}</div>`; return; }
  $('dbtns').hidden = false; $('dhint').hidden = false; $('decCount').textContent = `${dq.length} left to decide`;
  const src = await urlFor(it.renderKey || it.photoKey);
  st.innerHTML = `<div class="dcard" id="dcard">${src ? `<img class="${it.renderKey ? 'render' : ''}" alt="" src="${esc(src)}">` : ''}<span class="stamp st-k">KEEP</span><span class="stamp st-d">DONATE</span><span class="stamp st-r">REPAIR</span><div class="dinfo"><b>${esc(it.item || 'Unnamed piece')}</b><small>${esc([it.category, it.colour, it.season, it.condition].filter(Boolean).join(' · '))}</small>${it.aiSuggest ? `<div class="dsug">AI suggests <strong>${esc(it.aiSuggest)}</strong>${it.aiReason ? ': ' + esc(it.aiReason) : ''}</div>` : ''}</div></div>`;
  bindSwipe($('dcard'), it);
}
function bindSwipe(card, it) {
  let x0 = 0, y0 = 0, dx = 0, dy = 0, on = false; const stamps = card.querySelectorAll('.stamp');
  card.onpointerdown = e => { on = true; x0 = e.clientX; y0 = e.clientY; card.classList.add('drag'); card.setPointerCapture(e.pointerId); };
  card.onpointermove = e => { if (!on) return; dx = e.clientX - x0; dy = e.clientY - y0; card.style.transform = `translate(${dx}px,${dy}px) rotate(${dx / 18}deg)`;
    stamps[0].style.opacity = Math.max(0, Math.min(1, dx / 100)); stamps[1].style.opacity = Math.max(0, Math.min(1, -dx / 100)); stamps[2].style.opacity = Math.abs(dx) < 60 ? Math.max(0, Math.min(1, -dy / 120)) : 0; };
  const end = () => { if (!on) return; on = false; card.classList.remove('drag');
    if (dx > 100) decide(it, 'Keep'); else if (dx < -100) decide(it, 'Donate'); else if (dy < -120 && Math.abs(dx) < 80) decide(it, 'Repair');
    else { card.style.transform = ''; stamps.forEach(s => s.style.opacity = 0); } dx = dy = 0; };
  card.onpointerup = end; card.onpointercancel = end;
}
async function decide(it, d) {
  const card = $('dcard');
  if (d !== 'skip' && card) { const tx = d === 'Keep' ? '120vw' : d === 'Donate' ? '-120vw' : '0', ty = d === 'Repair' ? '-120vh' : '0'; card.style.transform = `translate(${tx},${ty}) rotate(${d === 'Keep' ? 20 : d === 'Donate' ? -20 : 0}deg)`; }
  dq = dq.filter(x => x !== it.id);
  if (d === 'skip') { dq.push(it.id); drawDec(); return; }
  dHist.push({ id: it.id, prev: it.decision });
  await save({ ...it, decision: d });
  setTimeout(drawDec, 180);
}
$('dbtns').onclick = e => { const b = e.target.closest('button'); const it = decItem(); if (b && it) decide(it, b.dataset.d); };
$('decUndo').onclick = async () => { const h = dHist.pop(); if (!h) return; const it = items.find(i => i.id === h.id); if (it) await save({ ...it, decision: h.prev }); dq.unshift(h.id); drawDec(); };
addEventListener('keydown', e => {
  if ($('dec').classList.contains('open')) { const m = { ArrowRight: 'Keep', ArrowLeft: 'Donate', ArrowUp: 'Repair', ArrowDown: 'skip' }[e.key]; const it = decItem(); if (m && it) { e.preventDefault(); decide(it, m); } if (e.key === 'Escape') closeDec(); }
  else if (e.key === 'Escape') document.querySelectorAll('.sheet.open').forEach(closeS);
});

// ---------- automatic names ----------
const triedName = new Set();
function autoName() {
  if (!cfg().key) return;
  for (const it of items) if (!it.item && it.photoKey && !TRANSIENT.includes(it.status) && !triedName.has(it.id)) { triedName.add(it.id); enqueue(it.id, false); }
}

// ---------- what to wear ----------
const OCCS = ['Everyday', 'Office', 'Wedding / walima', 'Formal dinner', 'Eid / family', 'Going out', 'Gym / sport', 'Travel'];
const WXS = ['Cold', 'Mild', 'Hot'];
let occ = LS.get('occ', 'Everyday'), wx = (m => [10, 11, 0, 1].includes(m) ? 'Cold' : [2, 3, 9].includes(m) ? 'Mild' : 'Hot')(new Date().getMonth()), outfits = LS.get('outfits', []);
function chipRow(el, list, val, set) {
  el.innerHTML = list.map(v => `<button class="chip" type="button" data-v="${esc(v)}" aria-pressed="${v === val}">${esc(v)}</button>`).join('');
  el.onclick = e => { const b = e.target.closest('[data-v]'); if (!b) return; set(b.dataset.v); [...el.children].forEach(c => c.setAttribute('aria-pressed', c === b)); };
}
const wearable = () => items.filter(i => i.decision !== 'Donate' && !TRANSIENT.includes(i.status));
const invLine = i => [i.id, i.item || 'Unnamed piece', i.category, i.colour, i.season, i.condition, i.fav ? 'favourite' : '', i.decision === 'Repair' ? 'needs repair' : ''].filter(Boolean).join(' | ');
async function showMe() {
  const b = await getBlob('me_photo').catch(() => null); const im = $('meImg');
  if (b) { dropUrl('me_photo'); im.src = await urlFor('me_photo'); im.hidden = false; $('meLbl').firstChild.textContent = 'Change your photo'; }
  else { im.hidden = true; $('meLbl').firstChild.textContent = 'Add your photo'; }
}
function openWear() {
  chipRow($('occRow'), OCCS, occ, v => { occ = v; LS.set('occ', v); });
  chipRow($('wxRow'), WXS, wx, v => { wx = v; });
  $('wearMsg').textContent = ''; showMe(); drawOutfits(); openS('wearSheet');
}
$('wearBtn').onclick = openWear;
$('meFile').onchange = async e => {
  const f = e.target.files && e.target.files[0]; e.target.value = ''; if (!f) return;
  try { const im = await loadImg(f); const b = await shrink(im, im.naturalWidth, im.naturalHeight, 1280, 0.88); await putBlob('me_photo', b); await showMe(); $('wearMsg').textContent = 'Your photo is saved on this phone.'; }
  catch (err) { $('wearMsg').textContent = 'That photo could not be opened. Try another one.'; }
};
function localOutfits() {
  const inv = wearable().filter(i => i.decision !== 'Repair');
  const by = cats => inv.filter(i => cats.includes(i.category)).sort((a, b) => (b.fav ? 1 : 0) - (a.fav ? 1 : 0) || Math.random() - 0.5);
  const formal = ['Wedding / walima', 'Formal dinner', 'Eid / family'].includes(occ);
  const full = by(occ === 'Gym / sport' ? ['Sportswear'] : formal ? ['Suits', 'Kurta & shalwar kameez'] : occ === 'Office' ? ['Uniform', 'Suits'] : ['Kurta & shalwar kameez']);
  const tops = by(formal || occ === 'Office' ? ['Shirts'] : ['Shirts', 'T-shirts']), bottoms = by(wx === 'Hot' && !formal ? ['Trousers', 'Jeans', 'Shorts'] : ['Trousers', 'Jeans']);
  const outer = wx === 'Cold' ? by(formal ? ['Waistcoats', 'Jackets & coats'] : ['Jackets & coats', 'Sweaters & hoodies']) : [], shoes = by(['Shoes']);
  const out = [];
  for (let n = 0; n < 3; n++) {
    const base = full[n] ? [full[n]] : tops[n] && bottoms[n % Math.max(1, bottoms.length)] ? [tops[n], bottoms[n % bottoms.length]] : [];
    if (!base.length) continue;
    const ids = [...base, outer[n % Math.max(1, outer.length)], shoes[n % Math.max(1, shoes.length)]].filter(Boolean).map(i => i.id);
    out.push({ title: `${occ} look ${n + 1}`, ids: [...new Set(ids)], why: 'Picked on this phone from your pieces, favourites first.', missing: shoes.length ? '' : 'Shoes' });
  }
  return out;
}
$('wearGo').onclick = async () => {
  const inv = wearable(), m = $('wearMsg'), btn = $('wearGo');
  if (inv.length < 2) { m.textContent = 'Add a few more pieces first.'; return; }
  if (!cfg().key) { outfits = localOutfits(); LS.set('outfits', outfits); drawOutfits(); m.textContent = outfits.length ? 'Quick picks made on this phone. Add your OpenRouter key in Settings for smarter ones.' : 'Not enough named pieces yet to put an outfit together.'; return; }
  btn.disabled = true; m.textContent = 'Putting outfits together…';
  try {
    const note = $('wearNote').value.trim();
    const prompt = `You are a men's stylist helping a man in Pakistan choose what to wear from his own wardrobe.
Occasion: ${occ}. Weather: ${wx}.${note ? ' His note: ' + note : ''}
His wardrobe, one piece per line as id | name | category | colour | season | condition | flags:
${inv.map(invLine).join('\n')}
Suggest 3 different complete outfits using only pieces from this list, by their exact ids. Prefer favourites when they fit. Avoid pieces that need repair. A kurta or shalwar kameez can be a whole outfit with shoes. Match colours well and suit the occasion and weather. If something important is missing, such as shoes or a jacket, name it in "missing".
Reply with only JSON: {"outfits":[{"title":"short name","ids":["id"],"why":"one sentence","missing":"what would complete it, or empty"}]}`;
    const r = parseJson((await chat(prompt, { temperature: 0.8 })).text);
    const ok = new Set(items.map(i => i.id));
    outfits = (r.outfits || []).map(o => ({ title: String(o.title || 'Outfit').slice(0, 60), ids: [...new Set((o.ids || []).map(String).filter(x => ok.has(x)))].slice(0, 6), why: String(o.why || '').slice(0, 200), missing: String(o.missing || '').slice(0, 80) })).filter(o => o.ids.length);
    LS.set('outfits', outfits); m.textContent = outfits.length ? '' : 'No outfit came back. Try again.'; drawOutfits();
  } catch (e) { m.textContent = e.message; }
  finally { btn.disabled = false; }
};
let outTick = 0;
async function drawOutfits() {
  const tick = ++outTick, box = $('wearOut'); const list = outfits.map(o => ({ ...o, pieces: o.ids.map(id => items.find(i => i.id === id)).filter(Boolean) })).filter(o => o.pieces.length);
  if (!list.length) { box.innerHTML = ''; return; }
  const pics = await Promise.all(list.map(o => Promise.all(o.pieces.map(p => urlFor(p.renderKey || p.photoKey)))));
  if (tick !== outTick) return;
  box.innerHTML = list.map((o, n) => `<div class="card"><b>${esc(o.title)}</b>
    <div class="othumbs">${o.pieces.map((p, k) => `<button type="button" class="othumb" data-open="${esc(p.id)}">${pics[n][k] ? `<img alt="" src="${esc(pics[n][k])}">` : ''}<span>${esc(p.item || p.category)}</span></button>`).join('')}</div>
    ${o.why ? `<p class="small">${esc(o.why)}</p>` : ''}${o.missing ? `<p class="small"><b>Missing:</b> ${esc(o.missing)}</p>` : ''}
    <div class="acts"><button class="ghost" type="button" data-try="${n}">Try it on</button>${o.missing ? `<button class="ghost" type="button" data-shopfor="${esc(o.missing)}">Find ${esc(o.missing.toLowerCase())} in shops</button>` : ''}</div></div>`).join('');
  box.onclick = e => {
    const o = e.target.closest('[data-open]'); if (o) { openView(o.dataset.open); return; }
    const t = e.target.closest('[data-try]'); if (t) { const x = list[+t.dataset.try]; tryOn(x.pieces, '', x.title); return; }
    const s = e.target.closest('[data-shopfor]'); if (s) { closeS($('wearSheet')); openShop(`${s.dataset.shopfor} to go with my ${occ.toLowerCase()} outfit`); }
  };
}

// ---------- try it on ----------
let tryBlob = null;
async function tryOn(pieces, text, title) {
  $('tryTitle').textContent = title ? 'Try on: ' + title : 'Try it on';
  $('tryImg').hidden = true; $('trySave').hidden = true; openS('trySheet');
  const m = $('tryMsg');
  if (!cfg().key) { m.textContent = 'Add your OpenRouter key in Settings first.'; return; }
  const me = await getBlob('me_photo').catch(() => null);
  if (!me) { m.textContent = 'Add a photo of yourself first: open What to wear and tap Add your photo.'; return; }
  m.textContent = 'Dressing you up… this takes about half a minute and costs about 5 US cents.';
  try {
    const ps = pieces.slice(0, 4), refs = [me];
    for (const p of ps) { const b = (await getBlob(p.renderKey || p.photoKey)) || (await Cloud.fetchBlob(p.renderKey || p.photoKey)); if (b) refs.push(b); }
    const urls = [];
    for (const b of refs) { const im = await loadImg(b); urls.push(await toDataUrl(await shrink(im, im.naturalWidth, im.naturalHeight, 1024, 0.88))); }
    const clothes = ps.length ? `The other images show clothes from his wardrobe: ${ps.map((p, k) => `image ${k + 2} is ${p.item || p.category}`).join('; ')}. Dress him in exactly these clothes, keeping each garment's colours, fabric, patterns and details.` : '';
    const prompt = `The first image is a photo of a man. ${clothes}${text ? ` Dress him in: ${text}.` : ''} Make one realistic photo of the same man, with the same face, skin tone, hair, beard, build and height, wearing this outfit. Full-length view, standing naturally, soft daylight, plain light background. Keep his face exactly as it is. No text, no watermark.`;
    const j = await call('/images', { model: cfg().rmodel, prompt, input_references: urls.map(u => ({ type: 'image_url', image_url: { url: u } })), aspect_ratio: '3:4' });
    tryBlob = await imgFromResp(j);
    const im = $('tryImg'); if (im.src.startsWith('blob:')) URL.revokeObjectURL(im.src);
    im.src = URL.createObjectURL(tryBlob); im.hidden = false; $('trySave').hidden = false; m.textContent = 'This is an AI picture, so small details can differ from your real clothes.';
  } catch (e) { m.textContent = e.message || 'The try-on did not work. Try again.'; }
}
$('trySave').onclick = () => { if (!tryBlob) return; const a = document.createElement('a'); a.href = URL.createObjectURL(tryBlob); a.download = 'try-on.' + (/png/.test(tryBlob.type) ? 'png' : 'jpg'); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };
$('vTry').onclick = () => { if (current) tryOn([current], '', current.item || 'this piece'); };

// ---------- shops ----------
const SHOPCHIPS = ['Fill gaps in my wardrobe', 'Walima outfit', 'Winter jacket', 'Formal shoes', 'Kurta', 'Casual shirts'];
let shopPick = SHOPCHIPS[0], shops = LS.get('shops', null);
function openShop(q) {
  $('shopArea').value = LS.get('area', '');
  if (q) { $('shopQ').value = q; shopPick = ''; }
  chipRow($('shopChips'), SHOPCHIPS, q ? '' : shopPick, v => { shopPick = v; $('shopQ').value = ''; });
  $('shopMsg').textContent = ''; drawShops(); openS('shopSheet');
}
$('shopBtn').onclick = () => openShop();
function wardrobeSummary() {
  const inv = wearable(), cc = {};
  inv.forEach(i => { cc[i.category] = (cc[i.category] || 0) + 1; });
  const named = inv.filter(i => i.item).map(i => i.item + (i.fav ? ' (favourite)' : '')).slice(0, 80);
  return `${inv.length} pieces. By category: ${Object.entries(cc).map(([k, v]) => k + ' ' + v).join(', ')}. Pieces: ${named.join('; ')}.`;
}
$('shopGo').onclick = async () => {
  const area = $('shopArea').value.trim(), m = $('shopMsg'), btn = $('shopGo');
  LS.set('area', area); Cloud.pushSettings();
  if (!area) { m.textContent = 'Type your area first.'; return; }
  if (!cfg().key) { m.textContent = 'Add your OpenRouter key in Settings first.'; return; }
  const want = $('shopQ').value.trim() || shopPick || 'Fill gaps in my wardrobe';
  btn.disabled = true; m.textContent = 'Searching shops… this takes up to a minute.';
  try {
    const prompt = `Find real clothing shops in or near ${area}, Pakistan, for a man who wants: ${want}.
His wardrobe, so you avoid repeats and match colours: ${wardrobeSummary()}
Search the web. Suggest 3 to 5 things to buy. For each, give 1 to 3 real shops, markets or brand outlets in or near ${area} where he can get it, and a rough price in PKR when the sources show one. Use only shops your search results support. Do not invent shops, addresses or links.
Reply with only JSON: {"suggestions":[{"what":"item to buy","why":"one sentence","price":"rough PKR range or empty","shops":[{"name":"","where":"area or address","url":"a link from your search results, or empty"}]}]}`;
    const { text, links } = await chat(prompt, { plugins: [{ id: 'web', max_results: 8 }], temperature: 0.4 });
    const r = parseJson(text);
    const hosts = new Set(links.map(l => { try { return new URL(l.url).hostname; } catch (e) { return ''; } }));
    const safe = u => { try { const x = new URL(u); return x.protocol === 'https:' && hosts.has(x.hostname) ? x.href : ''; } catch (e) { return ''; } };
    const seen = new Set();
    shops = { area, want, at: Date.now(),
      list: (r.suggestions || []).slice(0, 6).map(sg => ({ what: String(sg.what || '').slice(0, 80), why: String(sg.why || '').slice(0, 200), price: String(sg.price || '').slice(0, 40), shops: (sg.shops || []).slice(0, 3).map(sh => ({ name: String(sh.name || '').slice(0, 80), where: String(sh.where || '').slice(0, 120), url: safe(sh.url || '') })).filter(sh => sh.name) })).filter(sg => sg.what),
      sources: links.filter(l => !seen.has(l.url) && seen.add(l.url)).slice(0, 8) };
    LS.set('shops', shops); m.textContent = shops.list.length ? '' : 'Nothing useful came back. Try different words.'; drawShops();
  } catch (e) { m.textContent = e.message; }
  finally { btn.disabled = false; }
};
function drawShops() {
  const box = $('shopOut'); if (!shops || !shops.list || !shops.list.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<p class="small">For "${esc(shops.want)}" around ${esc(shops.area)}, found ${esc(new Date(shops.at).toLocaleString())}. Check prices and opening hours with the shop before you go.</p>` +
    shops.list.map((sg, n) => `<div class="card"><b>${esc(sg.what)}</b>${sg.price ? ` <span class="small">· ${esc(sg.price)}</span>` : ''}${sg.why ? `<p class="small">${esc(sg.why)}</p>` : ''}
    <ul class="shoplist">${sg.shops.map(sh => `<li>${sh.url ? `<a href="${esc(sh.url)}" target="_blank" rel="noopener noreferrer">${esc(sh.name)}</a>` : esc(sh.name)}${sh.where ? ` <span class="small">· ${esc(sh.where)}</span>` : ''}</li>`).join('')}</ul>
    <div class="acts"><button class="ghost" type="button" data-see="${n}">See it on me</button></div></div>`).join('') +
    (shops.sources && shops.sources.length ? `<details class="srcs"><summary>Sources</summary><ul>${shops.sources.map(l => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.title || new URL(l.url).hostname)}</a></li>`).join('')}</ul></details>` : '');
  box.onclick = e => { const b = e.target.closest('[data-see]'); if (b) { const sg = shops.list[+b.dataset.see]; tryOn([], sg.what, sg.what); } };
}

// ---------- settings ----------
function openSet() {
  const c = cfg(); $('s_key').value = c.key; $('s_key').type = 'password'; $('s_show').textContent = 'Show';
  $('s_rmodel').value = c.rmodel; $('s_tmodel').value = c.tmodel; $('s_auto').checked = !!c.auto; $('sMsg').textContent = ''; $('s_synckey').checked = !!LS.get('synckey', false); Cloud.showAuth();
  if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(s => { $('storeInfo').textContent = `Stored on this phone: about ${Math.round((s.usage || 0) / 1048576)} MB. Use Export everything now and then as a backup.`; }).catch(() => {});
  openS('setSheet');
}
$('setBtn').onclick = openSet;
$('s_show').onclick = () => { const k = $('s_key'); k.type = k.type === 'password' ? 'text' : 'password'; $('s_show').textContent = k.type === 'password' ? 'Show' : 'Hide'; };
$('sForm').onsubmit = e => {
  e.preventDefault();
  const k = $('s_key').value.trim(); if (k) LS.set('key', k); else LS.del('key');
  LS.set('rmodel', $('s_rmodel').value.trim() || DEF.rmodel); LS.set('tmodel', $('s_tmodel').value.trim() || DEF.tmodel); LS.set('auto', $('s_auto').checked);
  LS.set('synckey', $('s_synckey').checked);
  $('sMsg').textContent = Cloud.user ? 'Saved, on this phone and online.' : 'Saved on this phone.'; warn(''); render(); Cloud.pushSettings(); autoName();
};
$('s_clear').onclick = () => { LS.del('key'); $('s_key').value = ''; $('sMsg').textContent = 'Key removed from this phone.'; };
$('s_test').onclick = async () => {
  const k = $('s_key').value.trim(); if (!k) { $('sMsg').textContent = 'Type your key first.'; return; }
  $('sMsg').textContent = 'Checking…';
  try {
    const r = await fetch(API + '/key', { headers: { 'Authorization': 'Bearer ' + k } });
    if (r.status === 401) { $('sMsg').textContent = 'OpenRouter did not accept this key.'; return; }
    const j = await r.json().catch(() => null); const d = j && j.data;
    if (!r.ok) { $('sMsg').textContent = 'Could not check the key just now (' + r.status + ').'; return; }
    const left = d && d.limit_remaining != null ? ` Credit left on this key: $${Number(d.limit_remaining).toFixed(2)}.` : '';
    $('sMsg').textContent = 'The key works.' + left;
  } catch (e) { $('sMsg').textContent = 'Could not reach OpenRouter. Check your connection.'; }
};

// ---------- bulk render, export, import ----------
function updRenderAll() { const n = items.filter(i => !i.renderKey && !['reading', 'rendering', 'queued'].includes(i.status)).length; const b = $('renderAllBtn'); b.hidden = !n || !cfg().key; b.textContent = `Make missing renders (${n}, about $${(n * 0.04).toFixed(2)})`; }
$('renderAllBtn').onclick = async () => { for (const it of items.filter(i => !i.renderKey && !['reading', 'rendering', 'queued'].includes(i.status))) { const x = { ...it, status: 'queued' }; await save(x); enqueue(x.id, true); } };
const csvQ = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
function csv() { const cols = ['Item', 'Category', 'Colour', 'Season', 'Condition', 'Decision', "Where it's kept", 'Notes', 'AI suggestion', 'Added', 'Favourite']; return [cols, ...items.map(i => [i.item, i.category, i.colour, i.season, i.condition, i.decision, i.location, i.notes, i.aiSuggest, new Date(i.added).toLocaleDateString(), i.fav ? 'Yes' : ''])].map(r => r.map(csvQ).join(',')).join('\n'); }
function dlBlob(b, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
$('csvBtn').onclick = () => dlBlob(new Blob([csv()], { type: 'text/csv' }), 'wardrobe.csv');
$('exportBtn').onclick = async () => {
  if (!window.JSZip) { $('footMsg').textContent = 'Export needs an internet connection. Try again in a moment.'; return; }
  $('footMsg').textContent = 'Packing…';
  const z = new JSZip();
  z.file('wardrobe.json', JSON.stringify({ version: 1, items }, null, 1)); z.file('wardrobe.csv', csv());
  for (const it of items) { for (const k of [it.photoKey, it.renderKey].filter(Boolean)) { const b = (await getBlob(k)) || (await Cloud.fetchBlob(k)); if (b) z.file('images/' + k + (/png/.test(b.type) ? '.png' : '.jpg'), b); } }
  const out = await z.generateAsync({ type: 'blob' });
  dlBlob(out, `wardrobe-backup-${new Date().toISOString().slice(0, 10)}.zip`); $('footMsg').textContent = 'Backup ready.';
};
$('importFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  if (!window.JSZip) { $('footMsg').textContent = 'Restore needs an internet connection.'; return; }
  try {
    const z = await JSZip.loadAsync(f); const j = JSON.parse(await z.file('wardrobe.json').async('string'));
    let n = 0;
    for (const it of j.items || []) {
      if (!it || typeof it.id !== 'string' || items.some(i => i.id === it.id)) continue;
      for (const k of [it.photoKey, it.renderKey].filter(Boolean)) { const ent = z.file('images/' + k + '.jpg') || z.file('images/' + k + '.png'); if (ent) await putBlob(k, new Blob([await ent.async('uint8array')], { type: ent.name.endsWith('.png') ? 'image/png' : 'image/jpeg' })); }
      const clean = { ...it, status: '', updated: Date.now() }; await putItem(clean); items.push(clean); n++; Cloud.queueItem(clean.id); for (const k of [clean.photoKey, clean.renderKey].filter(Boolean)) Cloud.queueBlob(k);
    }
    items.sort((a, b) => b.added - a.added); render(); $('footMsg').textContent = `Restored ${n} piece${n === 1 ? '' : 's'}.`;
  } catch (err) { $('footMsg').textContent = 'That file is not a Wardrobe backup.'; }
};


// ---------- online sync (Supabase) ----------
// The URL and publishable key below are public by design. Your data is protected by
// sign-in and row level security: only your account can read or write it.
const SB_URL = 'https://hssfkybqwcjbfbeaspca.supabase.co';
const SB_KEY = 'sb_publishable_Sb6aKfsz9zDART4XB3CuNg_0UAgWYJC';
const TRANSIENT = ['reading', 'rendering', 'queued'];
const Cloud = {
  sb: null, user: null, busy: false, pendItems: new Set(), pendBlobs: new Set(), timer: 0,
  client() {
    if (this.sb) return this.sb;
    if (!window.supabase || !window.supabase.createClient) return null;
    this.sb = window.supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'wardrobe.auth' } });
    return this.sb;
  },
  path(key) { return this.user.id + '/' + key; },
  state(t) { $('syncState').textContent = t || ''; },
  async init() {
    for (let i = 0; i < 50 && !window.supabase; i++) await new Promise(r => setTimeout(r, 100));
    const sb = this.client(); if (!sb) { this.state(''); return; }
    const { data } = await sb.auth.getSession();
    this.user = data && data.session ? data.session.user : null;
    sb.auth.onAuthStateChange((_e, session) => { this.user = session ? session.user : null; this.showAuth(); });
    this.pendItems = new Set(LS.get('pendItems', [])); this.pendBlobs = new Set(LS.get('pendBlobs', []));
    this.showAuth();
    if (this.user) await this.syncAll();
    else this.state('Saved on this phone only. Sign in under Settings to keep it online.');
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && this.user) this.syncAll(); });
    addEventListener('online', () => { if (this.user) this.flush(); });
  },
  showAuth() {
    const on = !!this.user; $('syncOut').hidden = on; $('syncIn').hidden = !on;
    $('a_who').textContent = on ? 'Signed in as ' + (this.user.email || 'you') + '. Your wardrobe syncs to all phones signed in to this account.' : '';
  },
  save() { LS.set('pendItems', [...this.pendItems]); LS.set('pendBlobs', [...this.pendBlobs]); },
  queueItem(id) { this.pendItems.add(id); this.save(); this.later(); },
  queueBlob(key) { this.pendBlobs.add(key); this.save(); this.later(); },
  later() { if (!this.user) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 1500); },
  clean(it) { const d = { ...it }; if (TRANSIENT.includes(d.status)) d.status = ''; delete d.error; return d; },
  async flush() {
    if (!this.user || this.busy) return; this.busy = true;
    try {
      const sb = this.client();
      for (const key of [...this.pendBlobs]) {
        const b = await getBlob(key);
        if (b) { const { error } = await sb.storage.from('wardrobe').upload(this.path(key), b, { upsert: true, contentType: b.type || 'image/jpeg' }); if (error) throw error; }
        this.pendBlobs.delete(key); this.save();
      }
      const ids = [...this.pendItems];
      if (ids.length) {
        const rows = ids.map(id => items.find(i => i.id === id)).filter(Boolean).map(it => ({ id: it.id, user_id: this.user.id, data: this.clean(it), updated_at: new Date(it.updated || Date.now()).toISOString() }));
        if (rows.length) { const { error } = await sb.from('items').upsert(rows, { onConflict: 'user_id,id' }); if (error) throw error; }
        ids.forEach(id => this.pendItems.delete(id)); this.save();
      }
      const gone = LS.get('gone', []);
      if (gone.length) {
        const { error } = await sb.from('items').delete().in('id', gone.map(g => g.id)); if (error) throw error;
        const paths = gone.flatMap(g => g.keys).map(k => this.path(k)); if (paths.length) await sb.storage.from('wardrobe').remove(paths);
        LS.set('gone', []);
      }
      this.state('Synced online ✓');
    } catch (e) { this.state('Not synced yet: ' + (e && e.message ? e.message : 'no connection') + '. Tap Sync now in Settings to try again.'); }
    finally { this.busy = false; }
  },
  async syncAll() {
    if (!this.user) return; this.state('Syncing…');
    try {
      const sb = this.client();
      const { data, error } = await sb.from('items').select('id,data,updated_at');
      if (error) throw error;
      const remote = new Map((data || []).map(r => [r.id, r]));
      const seen = new Set(LS.get('seen', []));
      for (const r of remote.values()) {
        const loc = items.find(i => i.id === r.id); const rt = Date.parse(r.updated_at) || 0;
        if (!loc || (loc.updated || 0) < rt) { if (loc && TRANSIENT.includes(loc.status)) continue; await save({ ...r.data, id: r.id, updated: rt }, true); }
        else if ((loc.updated || 0) > rt) this.pendItems.add(loc.id);
        seen.add(r.id);
      }
      for (const it of [...items]) {
        if (remote.has(it.id)) continue;
        if (seen.has(it.id)) { // removed on another phone
          await delItem(it.id); for (const k of [it.photoKey, it.renderKey].filter(Boolean)) { await delBlob(k); dropUrl(k); }
          items = items.filter(i => i.id !== it.id); seen.delete(it.id);
        } else { this.pendItems.add(it.id); for (const k of [it.photoKey, it.renderKey].filter(Boolean)) if (await getBlob(k)) this.pendBlobs.add(k); }
      }
      LS.set('seen', [...seen]); this.save(); render();
      await this.pullSettings();
      await this.flush();
      autoName();
      LS.set('seen', [...new Set([...LS.get('seen', []), ...items.map(i => i.id)])]);
    } catch (e) { this.state('Could not sync just now. Your pieces are still saved on this phone.'); }
  },
  async fetchBlob(key) {
    if (!key || !this.user) return null;
    let data = null;
    try { const r = await this.client().storage.from('wardrobe').download(this.path(key)); if (r.error || !r.data) return null; data = r.data; }
    catch (e) { return null; }
    try { await putBlob(key, data); } catch (e) { /* still show it even if this phone can't keep a copy */ }
    return data;
  },
  removeBlobs(keys) { if (!this.user) return; this.client().storage.from('wardrobe').remove(keys.map(k => this.path(k))).catch(() => {}); },
  removeItem(it) {
    this.pendItems.delete(it.id); [it.photoKey, it.renderKey].forEach(k => this.pendBlobs.delete(k)); this.save();
    const gone = LS.get('gone', []); gone.push({ id: it.id, keys: [it.photoKey, it.renderKey].filter(Boolean) }); LS.set('gone', gone);
    this.later();
  },
  async pushSettings() {
    if (!this.user) return; const c = cfg();
    const data = { rmodel: c.rmodel, tmodel: c.tmodel, auto: !!c.auto, synckey: !!LS.get('synckey', false), area: LS.get('area', '') };
    if (data.synckey && c.key) data.key = c.key;
    try { await this.client().from('user_settings').upsert({ user_id: this.user.id, data, updated_at: new Date().toISOString() }); } catch (e) {}
  },
  async pullSettings() {
    const { data } = await this.client().from('user_settings').select('data').maybeSingle();
    const d = data && data.data; if (!d) { await this.pushSettings(); return; }
    if (d.rmodel) LS.set('rmodel', d.rmodel); if (d.tmodel) LS.set('tmodel', d.tmodel); if (typeof d.auto === 'boolean') LS.set('auto', d.auto); if (typeof d.area === 'string') LS.set('area', d.area);
    LS.set('synckey', !!d.synckey); if (d.synckey && d.key && !cfg().key) { LS.set('key', d.key); warn(''); }
    if (RETIRED[d.tmodel]) { LS.set('tmodel', DEF.tmodel); await this.pushSettings(); }
  },
  async signIn(create) {
    if (this.signing) return; this.signing = true; try { return await this._signIn(create); } finally { this.signing = false; }
  },
  async _signIn(create) {
    const email = $('a_email').value.trim(), password = $('a_pass').value, m = $('aMsg');
    if (!email || password.length < 8) { m.textContent = 'Type your email and a password of at least 8 characters.'; return; }
    const sb = this.client(); if (!sb) { m.textContent = 'Still loading, try again in a moment.'; return; }
    m.textContent = create ? 'Creating your account…' : 'Signing in…';
    try {
      if (create) {
        const r = await fetch(SB_URL + '/functions/v1/owner-signup', { method: 'POST', headers: { 'Content-Type': 'application/json', 'apikey': SB_KEY }, body: JSON.stringify({ email, password }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { m.textContent = j.error || 'Could not create the account.'; return; }
      }
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) { m.textContent = 'Sign in failed: ' + error.message; return; }
      this.user = data.user; $('a_pass').value = ''; this.showAuth();
      m.textContent = 'Signed in. Syncing your wardrobe…';
      await this.syncAll(); await this.pushSettings();
      m.textContent = 'Signed in and synced.';
    } catch (e) { m.textContent = 'Could not reach the server. Check your connection.'; }
  },
  async signOut() { try { await this.client().auth.signOut(); } catch (e) {} this.user = null; this.showAuth(); this.state('Saved on this phone only. Sign in under Settings to keep it online.'); $('aMsg').textContent = 'Signed out. Your pieces stay on this phone.'; }
};
$('a_in').onclick = () => Cloud.signIn(false);
$('a_new').onclick = () => Cloud.signIn(true);
$('a_out').onclick = () => Cloud.signOut();
$('a_sync').onclick = async () => { $('aMsg').textContent = 'Syncing…'; await Cloud.syncAll(); $('aMsg').textContent = $('syncState').textContent; };

// ---------- boot ----------
(async () => {
  try { items = (await allItems()).sort((a, b) => b.added - a.added); }
  catch (e) { warn('This browser is not letting the app save data. Try Safari or Chrome, outside private browsing.'); }
  // finish anything interrupted last time
  for (const it of items) if (['reading', 'rendering', 'queued'].includes(it.status)) { it.status = 'error'; it.error = 'Interrupted. Open it and tap Make a render to try again.'; putItem(it); }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  render();
  if (!cfg().key) warn('Add your OpenRouter key in Settings (⚙︎) so AI can fill in the details and make shop-style renders.');
  Cloud.init().finally(autoName);
})();
window.__wardrobe = { addPhoto, work, items: () => items };
})();
