import { createBackend } from './backend.js?v=20261204-143308';
import { t, lang, setLang, loc, applyStatic } from './i18n.js?v=20261204-143308';
import { BOARD_TITLE, PASSWORD_IS_NUMBER } from './config.js?v=20261204-143308';

// If the phone kept an older copy of the page while this code is newer (or
// the other way round), load the page fresh instead of breaking.
const VERSION = '20261204-143308';
{
  const meta = document.querySelector('meta[name="app-version"]');
  const pageVersion = meta && meta.content;
  let tried = null;
  try { tried = sessionStorage.getItem('pinboard-reload'); } catch { /* fine */ }
  if (pageVersion !== VERSION && tried !== VERSION) {
    try { sessionStorage.setItem('pinboard-reload', VERSION); } catch { /* fine */ }
    window.__pinboardReloading = true;
    location.replace(`${location.pathname}?v=${VERSION}${location.hash}`);
    throw new Error('Loading the latest version…');
  }
}

const $ = id => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
const NOTE_COLORS = { yellow: '#fff59d', pink: '#f8bbd0', blue: '#b3e5fc', green: '#c5e1a5', orange: '#ffcc80' };
const INK_COLORS = ['#e53935', '#1e88e5', '#43a047', '#fdd835', '#ffffff', '#111111'];
const INK_SIZES = [3, 6, 12];            // pen width in screen pixels at the time of drawing
const SLOP = 8;                           // px a finger may wobble before a tap becomes a drag
const MIN_SCALE = 0.05, MAX_SCALE = 5;
const MIN_W = 60, MAX_W = 6000;           // picture width on the board
const LIVE_EVERY_MS = 60;                 // how often a drag is sent to friends
const MAX_VIDEO_MB = 50;                  // Supabase free plan: 50 MB per file

let api;
const S = {
  photos: [], notes: [], strokes: [], comments: [],
  filter: null,            // { scale, from, to } in ms; null shows everything
  tlScale: 'month', selectedStroke: null,
  view: { tx: 0, ty: 0, scale: 1 },
  mode: 'move', selected: null,
  inkColor: INK_COLORS[0], inkSize: INK_SIZES[1],
  loadedAt: 0,
};
let unsubscribe = () => {};

const vp = $('viewport');
const world = $('world');

// ---------------------------------------------------------------------------
// Small helpers

function show(screenId) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== screenId;
}

let toastTimer;
// Messages sit just above whatever is open at the bottom of the screen.
function placeToast() {
  const el = $('toast');
  if (el.hidden) return;
  const bottom = document.querySelector('#screen-board:not([hidden]) .bottom');
  el.style.bottom = bottom ? `${window.innerHeight - bottom.getBoundingClientRect().top + 10}px` : '';
}
function toast(msg, ms = 2600) {
  const el = $('toast');
  el.textContent = msg; el.hidden = false;
  placeToast();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

function hashTilt(id, range) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) | 0;
  return ((Math.abs(h) % 1000) / 1000 * 2 - 1) * range;
}

function timeAgo(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return t('justNow');
  if (s < 3600) return t('minAgo', Math.floor(s / 60));
  if (s < 86400) return t('hAgo', Math.floor(s / 3600));
  if (s < 86400 * 7) return t('dAgo', Math.floor(s / 86400));
  return new Date(iso).toLocaleDateString(loc());
}

function busy(button, on, label) {
  if (on) { button.dataset.label = button.textContent; button.textContent = label || t('working'); }
  else if (button.dataset.label) button.textContent = button.dataset.label;
  button.disabled = on;
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r1 = v => Math.round(v * 10) / 10;
const r4 = v => Math.round(v * 10000) / 10000;
function me() { return api.user(); }
// Everyone shares one login, so "yours" means posted under your name on the board.
function isMine(x) { const u = me(); return !!(x && u && u.name && x.author_name === u.name); }
function photoById(id) { return S.photos.find(p => p.id === id); }
function commentCount(photoId) { return S.comments.filter(c => c.photo_id === photoId).length; }

// ---------------------------------------------------------------------------
// Dates. Every item has a date: its own taken_at, otherwise (for a note or
// line on a picture) the picture's date, otherwise when it was posted.
const ms = iso => new Date(iso).getTime();
function photoDate(p) { return ms(p.taken_at || p.created_at || Date.now()); }
function itemDate(x) {
  if (x.taken_at) return ms(x.taken_at);
  if (x.photo_id) { const p = photoById(x.photo_id); if (p) return photoDate(p); }
  return ms(x.created_at || Date.now());
}
function inRange(d) { return !S.filter || (d >= S.filter.from && d < S.filter.to); }
function photoActive(p) { return inRange(photoDate(p)); }
function itemActive(x) { return inRange(itemDate(x)); }
const fmtDate = d => new Date(d).toLocaleDateString(loc(), { day: 'numeric', month: 'short', year: 'numeric' });
function toLocalInput(d) {
  const t = new Date(d), pad = n => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`;
}
function fromLocalInput(v) { const t = new Date(v); return Number.isFinite(t.getTime()) ? t.toISOString() : null; }
// New things made while looking at another time are dated inside that time.
function dateForNewThing() {
  if (!S.filter || inRange(Date.now())) return null;
  return new Date(Math.min(S.filter.to - 1, S.filter.from + 12 * 3600 * 1000)).toISOString();
}

// ---------------------------------------------------------------------------
// Geometry. Pictures are stored by centre (x, y), width w and tilt rot.
// Things on a picture use u, v from 0 to 1 across its image.

function photoH(p) { return p.w * p.height / p.width; }

function vpRect() { return vp.getBoundingClientRect(); }
function toWorld(cx, cy) {
  const r = vpRect(), v = S.view;
  return { x: (cx - r.left - v.tx) / v.scale, y: (cy - r.top - v.ty) / v.scale };
}
function worldToPhoto(p, wx, wy) {
  const a = -p.rot * Math.PI / 180, dx = wx - p.x, dy = wy - p.y;
  const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
  return { u: lx / p.w + 0.5, v: ly / photoH(p) + 0.5, lx, ly };
}
function photoToWorld(p, u, v) {
  const a = p.rot * Math.PI / 180, lx = (u - 0.5) * p.w, ly = (v - 0.5) * photoH(p);
  return { x: p.x + lx * Math.cos(a) - ly * Math.sin(a), y: p.y + lx * Math.sin(a) + ly * Math.cos(a) };
}
function photoAt(wx, wy) {
  const sorted = S.photos.filter(photoActive).sort((a, b) => b.z - a.z);
  for (const p of sorted) {
    const { u, v } = worldToPhoto(p, wx, wy);
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) return p;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pan and zoom

let saveViewTimer;
function applyView() {
  const { tx, ty, scale } = S.view;
  world.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
  world.style.setProperty('--inv', String(1 / scale));
  const g = 24 * scale;
  vp.style.backgroundSize = `${g}px ${g}px`;
  vp.style.backgroundPosition = `${tx}px ${ty}px`;
  clearTimeout(saveViewTimer);
  saveViewTimer = setTimeout(() => {
    try { localStorage.setItem('pinboard-view', JSON.stringify(S.view)); } catch { /* fine */ }
  }, 400);
}

function zoomAt(sx, sy, factor) {
  const v = S.view, r = vpRect();
  const ns = clamp(v.scale * factor, MIN_SCALE, MAX_SCALE);
  const px = sx - r.left, py = sy - r.top;
  v.tx = px - (px - v.tx) * ns / v.scale;
  v.ty = py - (py - v.ty) * ns / v.scale;
  v.scale = ns;
  applyView();
}

function fitAll() {
  const r = vpRect();
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (x, y) => { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); };
  const anyActive = !S.filter || S.photos.some(photoActive) || S.notes.some(n => !n.photo_id && itemActive(n))
    || S.strokes.some(s => !s.photo_id && itemActive(s));
  const want = x => !anyActive || (x.width ? photoActive(x) : itemActive(x));
  for (const p of S.photos) {
    if (!want(p)) continue;
    const rad = Math.hypot(p.w, photoH(p)) * 0.6;
    add(p.x - rad, p.y - rad); add(p.x + rad, p.y + rad);
  }
  for (const n of S.notes) if (!n.photo_id && want(n)) { add(n.x - 110, n.y - 20); add(n.x + 110, n.y + 120); }
  for (const s of S.strokes) if (!s.photo_id && want(s)) for (const [x, y] of s.points) add(x, y);
  if (minX === Infinity) { S.view = { tx: r.width / 2, ty: r.height / 2, scale: 1 }; applyView(); return; }
  // Fit into the clear space between the title bar and whatever is open at the bottom.
  const top = 70, bottomBar = document.querySelector('.bottom');
  const bottom = bottomBar ? bottomBar.getBoundingClientRect().top - r.top - 10 : r.height - 150;
  const bw = maxX - minX, bh = maxY - minY;
  const scale = clamp(Math.min((r.width - 40) / bw, (bottom - top - 20) / bh), MIN_SCALE, 1.5);
  S.view = {
    scale,
    tx: r.width / 2 - (minX + bw / 2) * scale,
    ty: (top + bottom) / 2 - (minY + bh / 2) * scale,
  };
  applyView();
}

$('zoom-in').addEventListener('click', () => { const r = vpRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.4); });
$('zoom-out').addEventListener('click', () => { const r = vpRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1 / 1.4); });
$('zoom-fit').addEventListener('click', fitAll);
vp.addEventListener('wheel', e => {
  e.preventDefault();
  zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
}, { passive: false });
// Stop Safari zooming the whole page instead of the board.
for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, e => e.preventDefault());

// ---------------------------------------------------------------------------
// Drawing everything on the board

const photoEls = new Map();   // id -> { root, frame, img, svg, notes, cap, ppin }

function pathData(points, toSvg) {
  if (!points.length) return '';
  const P = points.map(toSvg);
  if (P.length === 1) return `M${P[0][0]} ${P[0][1]}l0.01 0`;
  let d = `M${P[0][0]} ${P[0][1]}`;
  for (let i = 1; i < P.length - 1; i++) {
    const mx = (P[i][0] + P[i + 1][0]) / 2, my = (P[i][1] + P[i + 1][1]) / 2;
    d += `Q${P[i][0]} ${P[i][1]} ${mx} ${my}`;
  }
  const L = P[P.length - 1];
  return `${d}L${L[0]} ${L[1]}`;
}

// A picture's ink uses a 1000-wide coordinate box so lines scale with it.
function photoSvgPoint(p) { const k = 1000 * p.height / p.width; return pt => [r1(pt[0] * 1000), r1(pt[1] * k)]; }
const boardSvgPoint = pt => pt;

function strokeEls(s) {
  const path = strokeEl(s);
  if (!itemActive(s)) path.classList.add('faded');
  if (S.selectedStroke && S.selectedStroke === s.id) path.classList.add('sel');
  if (!s.id || !itemActive(s)) return [path];
  const hit = document.createElementNS(SVG, 'path');
  hit.setAttribute('class', 'hit');
  hit.setAttribute('d', path.getAttribute('d'));
  hit.dataset.stroke = s.id;
  return [path, hit];
}

function strokeEl(s) {
  const p = s.photo_id ? photoById(s.photo_id) : null;
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('class', 'ink');
  path.setAttribute('stroke', s.color);
  path.setAttribute('stroke-width', String(p ? s.width * 1000 : s.width));
  path.setAttribute('d', pathData(s.points, p ? photoSvgPoint(p) : boardSvgPoint));
  return path;
}

function stickyEl(n) {
  const el = document.createElement('div');
  el.className = 'sticky';
  el.dataset.id = n.id || '';
  el.textContent = n.body;
  el.style.background = NOTE_COLORS[n.color] || NOTE_COLORS.yellow;
  el.style.setProperty('--tilt', `${hashTilt(n.id || n.body, 5)}deg`);
  el.setAttribute('role', 'button');
  el.setAttribute('aria-label', t('noteFrom', n.author_name || t('someone'), n.body));
  if (!itemActive(n)) el.classList.add('faded');
  if (n.photo_id) { el.style.left = `${n.x * 100}%`; el.style.top = `${n.y * 100}%`; }
  else { el.style.left = `${n.x}px`; el.style.top = `${n.y}px`; }
  return el;
}

function makePhotoEl(p) {
  const root = document.createElement('div');
  root.className = 'photo';
  root.dataset.id = p.id;
  const frame = document.createElement('div'); frame.className = 'frame';
  // Videos show only a still picture on the board. Live video players inside a
  // zoomed, moving board crash iPhone Safari, so clips play in a separate
  // player (openPlayer) with just one video loaded at a time.
  const img = document.createElement('img'); img.draggable = false;
  if (p.kind === 'video') { root.classList.add('video'); if (p.poster_url) img.src = p.poster_url; else img.hidden = true; }
  else img.src = p.url;
  img.setAttribute('aria-label', p.caption || t(p.kind === 'video' ? 'pinnedVideo' : 'pinnedPicture'));
  const svg = document.createElementNS(SVG, 'svg'); svg.setAttribute('class', 'ink-layer');
  svg.setAttribute('preserveAspectRatio', 'none');
  const notes = document.createElement('div'); notes.className = 'notes';
  const cap = document.createElement('div'); cap.className = 'cap';
  const ppin = document.createElement('div'); ppin.className = 'ppin';
  root.append(frame, img, svg, notes, cap, ppin);
  if (p.kind === 'video') {
    const tile = document.createElement('div');
    tile.className = 'vtile';
    root.insertBefore(tile, img);
    const play = document.createElement('div');
    play.className = 'play';
    play.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4l15 8-15 8z"/></svg>';
    root.insertBefore(play, svg);
  }
  const els = { root, frame, img, svg, notes, cap, ppin, url: p.url, poster: p.poster_url || '' };
  photoEls.set(p.id, els);
  $('photos-layer').append(root);
  return els;
}

// Position and size only: cheap enough to run on every finger move.
function placePhoto(p) {
  const e = photoEls.get(p.id);
  if (!e) return;
  const h = photoH(p), pad = p.w * 0.045, capH = p.w * 0.17;
  Object.assign(e.root.style, {
    left: `${p.x - p.w / 2}px`, top: `${p.y - h / 2}px`, width: `${p.w}px`, height: `${h}px`,
    transform: `rotate(${p.rot}deg)`,
  });
  Object.assign(e.frame.style, { left: `${-pad}px`, top: `${-pad}px`, width: `${p.w + pad * 2}px`, height: `${h + pad + capH}px` });
  Object.assign(e.cap.style, { top: `${h + pad * 0.35}px`, fontSize: `${p.w * 0.075}px`, padding: `0 ${pad}px` });
  const pin = p.w * 0.07;
  Object.assign(e.ppin.style, { width: `${pin}px`, height: `${pin}px`, marginLeft: `${-pin / 2}px`, top: `${-pad - pin * 0.35}px` });
  const sm = e.cap.querySelector('small');
  if (sm) sm.style.fontSize = `${p.w * 0.038}px`;
  const badge = e.root.querySelector('.cbadge');
  if (badge) badge.style.top = `${h + capH}px`;   // centred on the frame's bottom edge
}

function fillPhoto(p) {
  const e = photoEls.get(p.id) || makePhotoEl(p);
  if (p.kind === 'video') {
    if ((p.poster_url || '') !== e.poster) {
      e.poster = p.poster_url || '';
      if (e.poster) { e.img.src = e.poster; e.img.hidden = false; } else e.img.hidden = true;
    }
    e.url = p.url;
  } else if (e.url !== p.url && p.url) {
    e.img.src = p.url;   // signed links were renewed
    e.url = p.url;
  }
  e.svg.setAttribute('viewBox', `0 0 1000 ${1000 * p.height / p.width}`);
  e.svg.replaceChildren(...S.strokes.filter(s => s.photo_id === p.id).flatMap(strokeEls));
  e.notes.replaceChildren(...S.notes.filter(n => n.photo_id === p.id).map(stickyEl));
  e.cap.textContent = p.caption || '';
  const sm = document.createElement('small');
  sm.textContent = `${p.author_name || t('someone')} · ${p.taken_at ? fmtDate(photoDate(p)) : timeAgo(p.created_at)}`;
  // Outside the chosen time: the picture fades behind; its own notes and
  // lines fade with it unless they carry a date inside the time.
  const active = photoActive(p);
  e.root.classList.toggle('dim', !active);
  for (const part of [e.frame, e.img, e.cap, e.ppin, e.root.querySelector('.play'), e.root.querySelector('.vtile')]) if (part) part.classList.toggle('faded', !active);
  e.cap.append(sm);
  e.root.querySelectorAll('.cbadge').forEach(b => b.remove());
  const nComments = commentCount(p.id);
  if (nComments) {
    const b = document.createElement('div');
    b.className = 'cbadge';
    b.dataset.photo = p.id;
    b.textContent = t('commentCount', nComments);
    b.setAttribute('role', 'button');
    b.setAttribute('aria-label', t('commentsAria', nComments));
    e.root.append(b);
  }
  e.root.classList.toggle('selected', S.selected === p.id);
  e.root.querySelectorAll('.handle').forEach(h => h.remove());
  if (S.selected === p.id) {
    for (const [corner, l, t] of [['nw', 0, 0], ['ne', 100, 0], ['sw', 0, 100], ['se', 100, 100]]) {
      const hd = document.createElement('div');
      hd.className = `handle h-${corner}`;
      hd.dataset.photo = p.id;
      hd.style.left = `${l}%`; hd.style.top = `${t}%`;
      e.root.append(hd);
    }
  }
  placePhoto(p);
}

let renderQueued = false;
function renderSoon() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderAll(); });
}

function renderAll() {
  // Pictures outside the chosen time go to the back, behind the others.
  const sorted = [...S.photos].sort((a, b) => (photoActive(a) - photoActive(b)) || (a.z - b.z));
  const keep = new Set(sorted.map(p => p.id));
  for (const [id, e] of photoEls) if (!keep.has(id)) { e.root.remove(); photoEls.delete(id); }
  if (S.selected && !photoActive(photoById(S.selected) || {})) S.selected = null;
  sorted.forEach((p, i) => { fillPhoto(p); photoEls.get(p.id).root.style.zIndex = String(i + 1); });
  const boardStrokes = S.strokes.filter(s => !s.photo_id), boardNotes = S.notes.filter(n => !n.photo_id);
  $('board-ink').replaceChildren(...boardStrokes.filter(itemActive).flatMap(strokeEls));
  $('board-ink-faded').replaceChildren(...boardStrokes.filter(s => !itemActive(s)).flatMap(strokeEls));
  $('board-notes').replaceChildren(...boardNotes.filter(itemActive).map(stickyEl));
  $('board-notes-faded').replaceChildren(...boardNotes.filter(n => !itemActive(n)).map(stickyEl));
  if (S.selectedStroke && !S.strokes.some(s => s.id === S.selectedStroke && itemActive(s))) S.selectedStroke = null;
  renderTimeline();
  $('empty').hidden = S.photos.length + S.notes.length + S.strokes.length > 0;
  updateSelectionBar();
  updateUndo();
}

// ---------------------------------------------------------------------------
// Selecting a picture

function selectStroke(id) {
  S.selectedStroke = id;
  if (id) S.selected = null;
  renderAll();
  showHint();
}

function select(id) {
  if (S.selectedStroke) { S.selectedStroke = null; renderSoon(); }
  if (S.selected === id) return;
  const prev = S.selected;
  S.selected = id;
  for (const pid of [prev, id]) { const p = pid && photoById(pid); if (p) fillPhoto(p); }
  updateSelectionBar();
  showHint();
}

function updateSelectionBar() {
  const st = S.selectedStroke && S.strokes.find(s => s.id === S.selectedStroke);
  if (st) {
    $('photo-bar').hidden = false;
    $('photo-bar-info').textContent = t('lineBy', st.author_name || t('someone'));
    $('photo-comments').hidden = true;
    $('item-date').textContent = `📅 ${fmtDate(itemDate(st))}`;
    $('item-date').hidden = !isMine(st);
    $('photo-delete').hidden = !isMine(st);
    return;
  }
  const p = S.selected && photoById(S.selected);
  if (!p) { S.selected = null; $('photo-bar').hidden = true; return; }
  $('photo-bar').hidden = false;
  $('photo-bar-info').textContent = `${p.caption ? `${t('quote', p.caption)} · ` : ''}${p.author_name || t('someone')}`;
  $('photo-delete').hidden = !isMine(p);
  $('photo-comments').hidden = false;
  $('item-date').hidden = false;
  $('item-date').textContent = `📅 ${fmtDate(photoDate(p))}`;
  const n = commentCount(p.id);
  $('photo-comments').textContent = n ? t('commentCount', n) : t('commentButton');
}

$('photo-delete').addEventListener('click', async () => {
  const st = S.selectedStroke && S.strokes.find(s => s.id === S.selectedStroke);
  if (st) {
    if (!confirm(t('deleteLine'))) return;
    try {
      await api.deleteStroke(st.id);
      S.strokes = S.strokes.filter(s => s !== st);
      S.selectedStroke = null;
      renderAll();
    } catch (err) { toast(err.message, 4000); }
    return;
  }
  const p = S.selected && photoById(S.selected);
  if (!p || !confirm(t('deletePicture'))) return;
  try {
    await api.deletePhoto(p);
    S.photos = S.photos.filter(x => x.id !== p.id);
    S.notes = S.notes.filter(n => n.photo_id !== p.id);
    S.strokes = S.strokes.filter(s => s.photo_id !== p.id);
    S.comments = S.comments.filter(c => c.photo_id !== p.id);
    S.selected = null;
    renderAll();
    toast(t('pictureRemoved'));
  } catch (err) { toast(err.message, 4000); }
});

// ---------------------------------------------------------------------------
// Live moves: friends see a picture slide while it is dragged

let liveTimer = null, livePending = null, liveLast = 0;
function sendLive(msg) {
  livePending = msg;
  const wait = LIVE_EVERY_MS - (performance.now() - liveLast);
  if (wait <= 0) flushLive();
  else if (!liveTimer) liveTimer = setTimeout(flushLive, wait);
}
function flushLive() {
  clearTimeout(liveTimer); liveTimer = null;
  if (!livePending) return;
  api.sendLive(livePending);
  livePending = null; liveLast = performance.now();
}
function livePhoto(p) {
  sendLive({ kind: 'photo', id: p.id, x: r1(p.x), y: r1(p.y), w: r1(p.w), rot: r1(p.rot), z: p.z, by: me().name });
}

const remoteTimers = new Map();
function onLive(msg) {
  if (!msg || msg.kind !== 'photo') return;
  const p = photoById(msg.id);
  if (!p || (g && g.photo === p && g.type !== 'pending')) return;   // I'm holding it myself
  const zChanged = msg.z !== p.z;
  Object.assign(p, { x: msg.x, y: msg.y, w: msg.w, rot: msg.rot, z: msg.z });
  if (zChanged) renderAll(); else placePhoto(p);
  const e = photoEls.get(p.id);
  if (!e) return;
  e.root.classList.add('remote');
  e.root.dataset.mover = t('isMoving', String(msg.by || t('someone')).slice(0, 40));
  clearTimeout(remoteTimers.get(p.id));
  remoteTimers.set(p.id, setTimeout(() => e.root.classList.remove('remote'), 900));
}

// ---------------------------------------------------------------------------
// Touch, pen and mouse on the board

const pointers = new Map();   // pointerId -> { x, y }
let g = null;                 // the gesture in progress

vp.addEventListener('pointerdown', e => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  try { vp.setPointerCapture(e.pointerId); } catch { /* fine */ }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  $('menu').hidden = true;
  if (pointers.size === 2) { startPinch(e); return; }
  if (pointers.size > 2) return;
  startSingle(e);
});
vp.addEventListener('pointermove', e => {
  const pt = pointers.get(e.pointerId);
  if (!pt) return;
  pt.x = e.clientX; pt.y = e.clientY;
  if (g && (g.type === 'pinch' || g.type === 'photoPinch')) { movePinch(); return; }
  if (!g || g.id !== e.pointerId) return;
  moveSingle(e);
});
vp.addEventListener('pointerup', e => endPointer(e, false));
vp.addEventListener('pointercancel', e => endPointer(e, true));

function startSingle(e) {
  const t = e.target;
  const w = toWorld(e.clientX, e.clientY);
  if (S.mode === 'draw') { startStroke(e, w); return; }
  const badge = t.closest('.cbadge');
  const hit = t.closest('path.hit');
  const handle = t.closest('.handle');
  const noteEl = t.closest('.sticky');
  const photoEl = t.closest('.photo');
  g = {
    type: 'pending', id: e.pointerId, sx: e.clientX, sy: e.clientY, w,
    handle: handle ? { photo: photoById(handle.dataset.photo) } : null,
    note: noteEl ? S.notes.find(n => n.id === noteEl.dataset.id) : null,
    noteEl,
    photo: photoEl ? photoById(photoEl.dataset.id) : null,
    commentsFor: badge ? photoById(badge.dataset.photo) : null,
    stroke: hit ? S.strokes.find(s => s.id === hit.dataset.stroke) : null,
  };
}

function moveSingle(e) {
  const v = S.view;
  if (g.type === 'draw') { extendStroke(e); return; }
  if (g.type === 'pending') {
    if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) <= SLOP) return;
    beginDrag();
  }
  const dx = e.clientX - g.sx, dy = e.clientY - g.sy;
  if (g.type === 'pan') {
    v.tx = g.tx0 + dx; v.ty = g.ty0 + dy; applyView();
  } else if (g.type === 'photo') {
    g.photo.x = g.x0 + dx / v.scale; g.photo.y = g.y0 + dy / v.scale;
    placePhoto(g.photo); livePhoto(g.photo);
  } else if (g.type === 'resize') {
    const p = g.photo, w = toWorld(e.clientX, e.clientY);
    const { lx, ly } = worldToPhoto(p, w.x, w.y);
    p.w = clamp(Math.max(2 * Math.abs(lx), 2 * Math.abs(ly) * p.width / p.height), MIN_W, MAX_W);
    placePhoto(p); livePhoto(p);
  } else if (g.type === 'note') {
    const w = toWorld(e.clientX, e.clientY);
    g.ax = w.x + g.offX; g.ay = w.y + g.offY;
    g.noteEl.style.left = `${g.ax}px`; g.noteEl.style.top = `${g.ay}px`;
  }
}

function beginDrag() {
  const v = S.view;
  if (g.handle && g.handle.photo) {
    g.type = 'resize'; g.photo = g.handle.photo; g.w0 = g.photo.w;
    photoEls.get(g.photo.id).root.classList.add('moving');
  } else if (g.note && isMine(g.note) && S.mode !== 'draw') {
    // Lift the note onto the board while it is carried, so it can land anywhere.
    const n = g.note;
    const anchor = n.photo_id ? photoToWorld(photoById(n.photo_id), n.x, n.y) : { x: n.x, y: n.y };
    g.type = 'note'; g.offX = anchor.x - g.w.x; g.offY = anchor.y - g.w.y; g.ax = anchor.x; g.ay = anchor.y;
    $('board-notes').append(g.noteEl);
    g.noteEl.style.left = `${anchor.x}px`; g.noteEl.style.top = `${anchor.y}px`;
    g.noteEl.classList.add('dragging');
  } else if (g.photo && S.mode === 'move') {
    g.type = 'photo'; g.x0 = g.photo.x; g.y0 = g.photo.y;
    g.photo.z = Date.now();               // picking a picture up puts it on top
    select(g.photo.id);
    renderAll();
    photoEls.get(g.photo.id).root.classList.add('moving');
  } else {
    g.type = 'pan'; g.tx0 = v.tx; g.ty0 = v.ty;
  }
  g.sx = g.sx; // keep start point: deltas are measured from where the finger went down
}

function startPinch(e) {
  // A second finger: stop what the first one was doing.
  const held = g && (g.type === 'photo' || g.type === 'pending') ? g.photo : null;
  if (g && g.type === 'draw') cancelStroke();
  if (g && (g.type === 'photo' || g.type === 'resize' || g.type === 'note')) finishDrag();
  const [a, b] = [...pointers.values()];
  const d0 = Math.hypot(a.x - b.x, a.y - b.y) || 1;
  const a0 = Math.atan2(b.y - a.y, b.x - a.x);
  const second = e.target.closest('.photo');
  if (S.mode === 'move' && held && S.selected === held.id && second && second.dataset.id === held.id) {
    g = { type: 'photoPinch', photo: held, d0, a0, w0: held.w, rot0: held.rot };
    photoEls.get(held.id).root.classList.add('moving');
    return;
  }
  const v = S.view, r = vpRect();
  const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
  g = { type: 'pinch', d0, s0: v.scale, wx: (mx - v.tx) / v.scale, wy: (my - v.ty) / v.scale };
}

function movePinch() {
  const [a, b] = [...pointers.values()];
  if (!b) return;
  const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
  if (g.type === 'photoPinch') {
    const p = g.photo;
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    p.w = clamp(g.w0 * d / g.d0, MIN_W, MAX_W);
    p.rot = clamp(g.rot0 + (ang - g.a0) * 180 / Math.PI, -45, 45);
    placePhoto(p); livePhoto(p);
    return;
  }
  const v = S.view, r = vpRect();
  const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
  v.scale = clamp(g.s0 * d / g.d0, MIN_SCALE, MAX_SCALE);
  v.tx = mx - g.wx * v.scale; v.ty = my - g.wy * v.scale;
  applyView();
}

function endPointer(e, cancelled) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (g && (g.type === 'pinch' || g.type === 'photoPinch')) {
    if (g.type === 'photoPinch') savePhoto(g.photo, true);
    // Carry on panning with the finger that is still down.
    const rest = [...pointers.entries()][0];
    g = rest ? { type: 'pan', id: rest[0], sx: rest[1].x, sy: rest[1].y, tx0: S.view.tx, ty0: S.view.ty } : null;
    return;
  }
  if (!g || g.id !== e.pointerId) return;
  if (g.type === 'draw') { if (cancelled) cancelStroke(); else finishStroke(); }
  else if (g.type === 'pending') { if (!cancelled) tap(g, e); }
  else finishDrag();
  g = null;
}

function finishDrag() {
  if (g.type === 'photo' || g.type === 'resize') savePhoto(g.photo, g.type === 'photo');
  else if (g.type === 'note') dropNote();
}

async function savePhoto(p, withZ) {
  const e = photoEls.get(p.id);
  if (e) e.root.classList.remove('moving');
  livePhoto(p); flushLive();
  const fields = { x: r1(p.x), y: r1(p.y), w: r1(p.w), rot: r1(p.rot) };
  if (withZ) fields.z = p.z;
  try { await api.updatePhoto(p.id, fields); }
  catch (err) { toast(t('couldntSaveMove', err.message), 4000); }
}

function tap(gest, e) {
  if (gest.commentsFor) { openComments(gest.commentsFor); return; }
  if (gest.note) { openNoteSheet(gest.note); return; }
  if (S.mode === 'note') {
    const p = photoAt(gest.w.x, gest.w.y);
    if (p) { const { u, v } = worldToPhoto(p, gest.w.x, gest.w.y); openNoteSheet(null, { photo_id: p.id, x: r4(u), y: r4(v) }); }
    else openNoteSheet(null, { photo_id: null, x: r1(gest.w.x), y: r1(gest.w.y) });
    return;
  }
  if (S.mode === 'move' && gest.stroke) { selectStroke(gest.stroke.id); return; }
  if (S.mode === 'move') {
    select(gest.photo ? gest.photo.id : null);
    if (gest.photo && gest.photo.kind === 'video' && !gest.handle) openPlayer(gest.photo);
  }
}

// ---------------------------------------------------------------------------
// Video player: one clip at a time, over the board

let playing = null;        // the post being played
let playerOpenedAt = 0;
function openPlayer(p) {
  const v = $('player-video');
  playing = p;
  $('player-caption').textContent = p.caption || t('video');
  $('player-meta').textContent = `${p.author_name || t('someone')} · ${p.taken_at ? fmtDate(photoDate(p)) : timeAgo(p.created_at)}`;
  $('player').hidden = false;
  playerOpenedAt = performance.now();
  // Needed to grab a still picture from the clip (the storage allows it).
  v.crossOrigin = 'anonymous';
  v.poster = p.poster_url || '';
  v.src = p.url;
  v.muted = false;
  v.play().catch(() => { /* the play button on the player still works */ });
}
function closePlayer() {
  const v = $('player-video');
  v.pause();
  v.removeAttribute('src'); v.removeAttribute('poster');
  v.load();                // lets the phone free the memory straight away
  $('player').hidden = true;
  playing = null;
}
$('player-close').addEventListener('click', closePlayer);
$('player').addEventListener('click', e => {
  if (e.target === $('player') && performance.now() - playerOpenedAt > 450) closePlayer();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('player').hidden) closePlayer(); });
$('player-video').addEventListener('error', () => {
  if (playing) toast(t('cantPlay'), 4500);
});
// A clip without a still picture gets one from the first moment it plays.
$('player-video').addEventListener('timeupdate', async () => {
  const v = $('player-video'), p = playing;
  if (!p || p.poster_url || p.posterTried || v.currentTime < 0.25 || !v.videoWidth) return;
  p.posterTried = true;
  try {
    const scale = Math.min(1, 800 / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
    if (!blob) return;
    const saved = await api.savePoster(p, blob).catch(() => null);
    p.poster_url = saved ? saved.poster_url : URL.createObjectURL(blob);   // at least for this visit
    if (saved) p.poster_path = saved.poster_path;
    if (photoEls.has(p.id)) fillPhoto(p);
  } catch { /* keep the dark tile */ }
});

// ---------------------------------------------------------------------------
// Drawing

function startStroke(e, w) {
  const p = photoAt(w.x, w.y);
  const svg = p ? photoEls.get(p.id).svg : $('board-ink');
  const stroke = {
    photo_id: p ? p.id : null, color: S.inkColor,
    width: p ? S.inkSize / S.view.scale / p.w : S.inkSize / S.view.scale,
    points: [], author_id: me().id, author_name: me().name,
  };
  const path = strokeEl(stroke);
  svg.append(path);
  g = { type: 'draw', id: e.pointerId, stroke, photo: p, path, lastX: null, lastY: null };
  addPoint(e.clientX, e.clientY);
}

function addPoint(cx, cy) {
  if (g.lastX !== null && Math.hypot(cx - g.lastX, cy - g.lastY) < 1.5) return;
  g.lastX = cx; g.lastY = cy;
  const w = toWorld(cx, cy);
  if (g.photo) { const { u, v } = worldToPhoto(g.photo, w.x, w.y); g.stroke.points.push([r4(u), r4(v)]); }
  else g.stroke.points.push([r1(w.x), r1(w.y)]);
}

function extendStroke(e) {
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  for (const ev of (evs.length ? evs : [e])) addPoint(ev.clientX, ev.clientY);
  if (g.stroke.points.length >= 4000) return;
  g.path.setAttribute('d', pathData(g.stroke.points, g.photo ? photoSvgPoint(g.photo) : boardSvgPoint));
}

function cancelStroke() { if (g && g.path) g.path.remove(); }

async function finishStroke() {
  const local = g.stroke;
  local.points = local.points.slice(0, 4000);
  S.strokes.push(local);
  updateUndo();
  $('empty').hidden = true;
  const { photo_id, points, color, width } = local;
  const taken_at = photo_id ? null : dateForNewThing();
  if (taken_at) local.taken_at = taken_at;
  try {
    const saved = await api.addStroke({ photo_id, points, color, width, ...(taken_at ? { taken_at } : {}) });
    local.id = saved.id;
    renderSoon();   // now it has an id, it can be tapped to select it
  } catch (err) {
    S.strokes = S.strokes.filter(x => x !== local);
    renderSoon();
    toast(t('couldntSaveLine', err.message), 4000);
  }
}

function myLastStroke() {
  for (let i = S.strokes.length - 1; i >= 0; i--) if (isMine(S.strokes[i])) return S.strokes[i];
  return null;
}
function updateUndo() { $('undo-btn').disabled = !myLastStroke(); }

$('undo-btn').addEventListener('click', async () => {
  const s = myLastStroke();
  if (!s) return;
  S.strokes = S.strokes.filter(x => x !== s);
  renderAll();
  if (!s.id) return;
  try { await api.deleteStroke(s.id); }
  catch (err) { S.strokes.push(s); renderAll(); toast(err.message, 4000); }
});

for (const color of INK_COLORS) {
  const b = document.createElement('button');
  b.style.background = color;
  b.dataset.i18nAriaColor = color;
  b.setAttribute('aria-label', t('penColour', color));
  b.setAttribute('aria-pressed', String(color === S.inkColor));
  b.addEventListener('click', () => {
    S.inkColor = color;
    for (const x of $('swatches').children) x.setAttribute('aria-pressed', String(x === b));
  });
  $('swatches').append(b);
}
INK_SIZES.forEach((size, i) => {
  const b = document.createElement('button');
  const dot = document.createElement('span');
  dot.style.width = dot.style.height = `${5 + i * 6}px`;
  b.append(dot);
  b.dataset.pen = String(i);
  b.setAttribute('aria-label', t('pens')[i]);
  b.setAttribute('aria-pressed', String(size === S.inkSize));
  b.addEventListener('click', () => {
    S.inkSize = size;
    for (const x of $('sizes').children) x.setAttribute('aria-pressed', String(x === b));
  });
  $('sizes').append(b);
});

// ---------------------------------------------------------------------------
// Modes

// Hints come from the translations: hint_move, hint_selected, …
let hintTimer;
function showHint() {
  const key = !$('timeline').hidden ? 'timeline'
    : S.mode === 'move' && S.selectedStroke ? 'line'
    : S.mode === 'move' && S.selected ? 'selected' : S.mode;
  $('hint').textContent = t(`hint_${key}`);
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { $('hint').textContent = ''; }, 5000);
}

function setMode(mode) {
  S.mode = mode;
  vp.dataset.mode = mode;
  for (const b of document.querySelectorAll('.mode[data-mode]')) {
    const on = b.dataset.mode === mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  }
  $('draw-tools').hidden = mode !== 'draw';
  if (mode !== 'move') { select(null); if (S.selectedStroke) { S.selectedStroke = null; renderSoon(); } }
  if (mode === 'draw' && !$('timeline').hidden) { $('timeline').hidden = true; renderTimeline(); }
  showHint();
  updateUndo();
}
for (const b of document.querySelectorAll('.mode[data-mode]')) b.addEventListener('click', () => setMode(b.dataset.mode));

// ---------------------------------------------------------------------------
// Notes

let noteTarget = null;   // { note } for an existing note, or { at } for a new one
let noteColor = 'yellow';
let noteSheetOpenedAt = 0;   // the finger-up that opens the sheet is followed by a click; ignore it

for (const [name, hex] of Object.entries(NOTE_COLORS)) {
  const b = document.createElement('button');
  b.type = 'button';
  b.style.background = hex;
  b.dataset.color = name;
  b.setAttribute('aria-label', `${name} note`);
  b.addEventListener('click', () => pickNoteColor(name));
  $('note-colors').append(b);
}
function pickNoteColor(name) {
  noteColor = name;
  $('note-text').style.setProperty('--note-bg', NOTE_COLORS[name]);
  for (const b of $('note-colors').children) b.setAttribute('aria-pressed', String(b.dataset.color === name));
}

function openNoteSheet(note, at) {
  noteTarget = note ? { note } : { at };
  const mine = !note || isMine(note);
  const ta = $('note-text');
  ta.value = note ? note.body : '';
  ta.readOnly = !mine;
  $('note-colors').hidden = !mine;
  $('note-save').hidden = !mine;
  $('note-save').textContent = note ? t('save') : t('pinNote');
  $('note-delete').hidden = !(note && mine);
  $('note-cancel').textContent = mine ? t('cancel') : t('close');
  $('note-author').textContent = note
    ? `${note.author_name || t('someone')} · ${timeAgo(note.created_at || new Date().toISOString())}`
    : (at.photo_id ? t('newNotePicture') : t('newNoteBoard'));
  $('note-date').hidden = !(note && mine && note.id);
  if (note) $('note-date').textContent = `📅 ${fmtDate(itemDate(note))}`;
  pickNoteColor(note ? (note.color in NOTE_COLORS ? note.color : 'yellow') : noteColor);
  $('note-sheet').hidden = false;
  noteSheetOpenedAt = performance.now();
  if (mine) setTimeout(() => ta.focus(), 50);
}
function closeNoteSheet() { $('note-sheet').hidden = true; noteTarget = null; $('note-text').blur(); }
$('note-cancel').addEventListener('click', closeNoteSheet);
$('note-sheet').addEventListener('click', e => {
  if (e.target === $('note-sheet') && performance.now() - noteSheetOpenedAt > 450) closeNoteSheet();
});

$('note-form').addEventListener('submit', async e => {
  e.preventDefault();
  const body = $('note-text').value.trim();
  if (!body || !noteTarget) return;
  const btn = $('note-save');
  busy(btn, true, t('saving'));
  try {
    if (noteTarget.note) {
      const n = noteTarget.note;
      await api.updateNote(n.id, { body, color: noteColor });
      n.body = body; n.color = noteColor;
    } else {
      const taken_at = noteTarget.at.photo_id ? null : dateForNewThing();
      const saved = await api.addNote({ ...noteTarget.at, body, color: noteColor, ...(taken_at ? { taken_at } : {}) });
      if (!S.notes.some(n => n.id === saved.id)) S.notes.push(saved);
    }
    renderAll();
    closeNoteSheet();
  } catch (err) { toast(t('couldntSaveNote', err.message), 4000); }
  finally { busy(btn, false); }
});

$('note-delete').addEventListener('click', async () => {
  const n = noteTarget && noteTarget.note;
  if (!n) return;
  try {
    await api.deleteNote(n.id);
    S.notes = S.notes.filter(x => x.id !== n.id);
    renderAll();
    closeNoteSheet();
  } catch (err) { toast(err.message, 4000); }
});

// A carried note lands on whatever picture is under it, or on the board.
async function dropNote() {
  const n = g.note, before = { photo_id: n.photo_id, x: n.x, y: n.y };
  const p = photoAt(g.ax, g.ay);
  if (p) { const { u, v } = worldToPhoto(p, g.ax, g.ay); Object.assign(n, { photo_id: p.id, x: r4(u), y: r4(v) }); }
  else Object.assign(n, { photo_id: null, x: r1(g.ax), y: r1(g.ay) });
  renderAll();
  try { await api.updateNote(n.id, { photo_id: n.photo_id, x: n.x, y: n.y }); }
  catch (err) { Object.assign(n, before); renderAll(); toast(t('couldntMoveNote', err.message), 4000); }
}

// ---------------------------------------------------------------------------
// Comments under a picture or clip

let commentsFor = null;          // photo id whose comments are open
let commentsOpenedAt = 0;

function openComments(p) {
  commentsFor = p.id;
  $('comments-thumb').src = p.kind === 'video' ? (p.poster_url || '') : (p.url || '');
  $('comments-caption').textContent = p.caption || t(p.kind === 'video' ? 'video' : 'picture');
  $('comments-meta').textContent = `${t('pinnedBy', p.author_name || t('someone'))} · ${timeAgo(p.created_at)}`;
  $('comment-text').value = '';
  sizeCommentBox();
  $('comments-sheet').hidden = false;
  renderComments();
  $('comment-list').scrollTop = $('comment-list').scrollHeight;
  commentsOpenedAt = performance.now();
}

function closeComments() {
  $('comments-sheet').hidden = true;
  commentsFor = null;
  $('comment-text').blur();
}

function renderComments() {
  if (!commentsFor) return;
  const list = $('comment-list');
  const items = S.comments.filter(c => c.photo_id === commentsFor)
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  list.replaceChildren(...items.map(c => {
    const li = document.createElement('li');
    li.className = `comment${isMine(c) ? ' mine' : ''}`;
    const who = document.createElement('div');
    who.className = 'who';
    who.textContent = c.author_name || t('someone');
    const when = document.createElement('span');
    when.className = 'when';
    when.textContent = timeAgo(c.created_at || new Date().toISOString());
    who.append(when);
    const text = document.createElement('div');
    text.className = 'text';
    text.textContent = c.body;
    li.append(who, text);
    if (isMine(c) && c.id) {
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'del'; del.textContent = t('delete');
      del.addEventListener('click', () => deleteComment(c));
      li.append(del);
    }
    return li;
  }));
  $('comments-empty').hidden = items.length > 0;
  if (nearBottom) list.scrollTop = list.scrollHeight;
}

async function deleteComment(c) {
  if (!confirm(t('deleteComment'))) return;
  try {
    await api.deleteComment(c.id);
    S.comments = S.comments.filter(x => x.id !== c.id);
    renderComments(); renderSoon();
  } catch (err) { toast(err.message, 4000); }
}

function sizeCommentBox() {
  const t = $('comment-text');
  t.style.height = 'auto';
  t.style.height = `${Math.min(120, t.scrollHeight || 44)}px`;
}
$('comment-text').addEventListener('input', sizeCommentBox);
$('comment-text').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); const f = $('comment-form'); if (f.requestSubmit) f.requestSubmit(); else f.dispatchEvent(new Event('submit', { cancelable: true })); }
});

$('comment-form').addEventListener('submit', async e => {
  e.preventDefault();
  const body = $('comment-text').value.trim();
  if (!body || !commentsFor) return;
  const btn = $('comment-send');
  busy(btn, true, '…');
  try {
    const saved = await api.addComment(commentsFor, body);
    if (!S.comments.some(c => c.id === saved.id)) S.comments.push(saved);
    $('comment-text').value = '';
    sizeCommentBox();
    renderComments();
    $('comment-list').scrollTop = $('comment-list').scrollHeight;
    renderSoon();
  } catch (err) { toast(t('couldntSend', err.message), 4500); }
  finally { busy(btn, false); }
});

$('comments-close').addEventListener('click', closeComments);
$('comments-sheet').addEventListener('click', e => {
  if (e.target === $('comments-sheet') && performance.now() - commentsOpenedAt > 450) closeComments();
});
$('photo-comments').addEventListener('click', () => {
  const p = S.selected && photoById(S.selected);
  if (p) openComments(p);
});

// ---------------------------------------------------------------------------
// Timeline: pick a time, and everything outside it fades behind

const SCALES = ['day', 'week', 'month', 'year'];
function periodStart(scale, d) {
  const t = new Date(d);
  t.setHours(0, 0, 0, 0);
  if (scale === 'week') t.setDate(t.getDate() - ((t.getDay() + 6) % 7));   // weeks start on Monday
  if (scale === 'month') t.setDate(1);
  if (scale === 'year') { t.setMonth(0, 1); }
  return t.getTime();
}
function periodAdd(scale, start, n) {
  const t = new Date(start);
  if (scale === 'day') t.setDate(t.getDate() + n);
  if (scale === 'week') t.setDate(t.getDate() + 7 * n);
  if (scale === 'month') t.setMonth(t.getMonth() + n);
  if (scale === 'year') t.setFullYear(t.getFullYear() + n);
  return t.getTime();
}
function unitText(unit, t) {
  const d = new Date(t);
  if (unit === 'year') return String(d.getFullYear());
  if (unit === 'month') return d.toLocaleDateString(loc(), { month: 'short', year: 'numeric' });
  return d.toLocaleDateString(loc(), { day: 'numeric', month: 'short', year: 'numeric' });
}
function filterLabel(f) {
  if (!f) return '';
  const L = (d, o) => new Date(d).toLocaleDateString(loc(), o);
  const unit = f.scale || 'day', single = f.to === periodAdd(unit, f.from, 1);
  if (single) {
    if (unit === 'day') return L(f.from, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    if (unit === 'week') return t('weekOf', L(f.from, { day: 'numeric', month: 'short', year: 'numeric' }));
    if (unit === 'month') return L(f.from, { month: 'long', year: 'numeric' });
    return String(new Date(f.from).getFullYear());
  }
  const end = f.to - 1, sameYear = new Date(f.from).getFullYear() === new Date(end).getFullYear();
  if (unit === 'year') return `${new Date(f.from).getFullYear()}${t('rangeSep')}${new Date(end).getFullYear()}`;
  if (unit === 'month') return sameYear
    ? `${L(f.from, { month: 'short' })}${t('rangeSep')}${L(end, { month: 'short', year: 'numeric' })}`
    : `${unitText('month', f.from)}${t('rangeSep')}${unitText('month', end)}`;
  return sameYear
    ? `${L(f.from, { day: 'numeric', month: 'short' })}${t('rangeSep')}${L(end, { day: 'numeric', month: 'short', year: 'numeric' })}`
    : `${unitText('day', f.from)}${t('rangeSep')}${unitText('day', end)}`;
}

function allDates() {
  return [...S.photos.map(photoDate), ...S.notes.map(itemDate), ...S.strokes.map(itemDate)];
}

function setFilter(f) {
  S.filter = f;
  S.selected = null; S.selectedStroke = null;
  renderAll();
  if (f) bringActiveIntoView();
}

// If nothing from the chosen time is on screen, move the board to show it.
function bringActiveIntoView() {
  const r = vpRect();
  const top = r.top + 60, bottom = document.querySelector('.bottom').getBoundingClientRect().top;
  const els = [
    ...[...photoEls.entries()].filter(([id]) => photoActive(photoById(id) || {})).map(([, e]) => e.frame),
    ...document.querySelectorAll('#board-notes .sticky, #board-ink path.ink'),
  ];
  if (!els.length) return;
  const seen = els.some(el => { const b = el.getBoundingClientRect(); return b.bottom > top && b.top < bottom && b.right > r.left && b.left < r.right; });
  if (!seen) fitAll();
}

// ---- The two-handle slider -------------------------------------------------
// The line shows a stretch of time (the "axis"); the two handles mark the
// start and end of the window. Handles snap to whole days, weeks, months or
// years, depending on the scale chosen.

const APPROX = { day: 864e5, week: 7 * 864e5, month: 30.44 * 864e5, year: 365.25 * 864e5 };
const AXIS_PERIODS = { day: 45, week: 30, month: 24, year: 0 };   // 0: always the whole history
let axis = null;   // { from, to }

function snap(t) {
  const sc = S.tlScale, a = periodStart(sc, t), b = periodAdd(sc, a, 1);
  return t - a < b - t ? a : b;
}
function periodsBetween(from, to) {
  let n = 0;
  for (let t = from; t < to && n < 5000; t = periodAdd(S.tlScale, t, 1)) n++;
  return Math.max(1, n);
}
function dataSpan() {
  const d = allDates(), now = Date.now();
  return { lo: Math.min(now, ...d), hi: Math.max(now, ...d) };
}
function makeAxis(centre) {
  const sc = S.tlScale, { lo, hi } = dataSpan();
  let from = periodAdd(sc, periodStart(sc, lo), -1), to = periodAdd(sc, periodStart(sc, hi), sc === 'year' ? 1 : 2);
  const want = AXIS_PERIODS[sc];
  if (want && (to - from) / APPROX[sc] > want) {
    if (centre == null) { to = periodAdd(sc, periodStart(sc, hi), 1); from = periodAdd(sc, to, -want); }
    else { from = periodAdd(sc, periodStart(sc, centre), -Math.floor(want / 2)); to = periodAdd(sc, from, want); }
  }
  if (sc === 'year' && (to - from) < 3 * APPROX.year) from = periodAdd('year', to, -3);
  axis = { from, to };
}
function ensureAxisShowsWindow() {
  if (!axis) makeAxis(S.filter ? (S.filter.from + S.filter.to) / 2 : null);
  if (!S.filter) return;
  const { from, to } = S.filter, len = axis.to - axis.from, margin = len * 0.08;
  if (from < axis.from + margin || to > axis.to - margin || to - from > len) makeAxis((from + to) / 2);
}

function windowLabel(f) {
  if (!f) return t('everything');
  return filterLabel(f);
}
function windowFor(from, to) { return { scale: S.tlScale, from, to }; }

function renderTimeline() {
  const pill = $('filter-pill'), open = !$('timeline').hidden;
  pill.hidden = !S.filter || open;
  $('filter-label').textContent = `🕒 ${filterLabel(S.filter)}`;
  $('tl-btn').setAttribute('aria-pressed', String(open || !!S.filter));
  if (!open) return;
  for (const b of $('tl-scales').children) b.setAttribute('aria-pressed', String(b.dataset.scale === S.tlScale));
  $('tl-from').value = S.filter ? toLocalInput(S.filter.from).slice(0, 10) : '';
  $('tl-to').value = S.filter ? toLocalInput(S.filter.to - 1).slice(0, 10) : '';
  ensureAxisShowsWindow();
  drawSlider();
}

function drawSlider() {
  const el = $('tl-slider'), W = el.clientWidth, PAD = 18, inner = Math.max(1, W - PAD * 2);
  const x = t => PAD + (t - axis.from) / (axis.to - axis.from) * inner;
  const f = S.filter || { from: axis.from, to: axis.to };
  const x1 = clamp(x(f.from), PAD, PAD + inner), x2 = clamp(x(f.to), PAD, PAD + inner);
  $('tl-sel').style.left = `${x1}px`; $('tl-sel').style.width = `${Math.max(2, x2 - x1)}px`;
  $('tl-h1').style.left = `${x1}px`; $('tl-h2').style.left = `${x2}px`;
  $('tl-h1').setAttribute('aria-valuetext', fmtDate(f.from));
  $('tl-h2').setAttribute('aria-valuetext', fmtDate(f.to - 1));

  // Marks where things were posted: tall for pictures and videos, short for notes and lines.
  const marks = [];
  let before = 0, after = 0;
  const mark = (t, tall) => {
    if (t < axis.from) { if (tall) before++; return; }
    if (t >= axis.to) { if (tall) after++; return; }
    const m = document.createElement('span');
    m.className = `tl-mark${tall ? ' tall' : ''}${inRange(t) ? ' on' : ''}`;
    m.style.left = `${x(t)}px`;
    marks.push(m);
  };
  for (const n of S.notes) mark(itemDate(n), false);
  for (const st of S.strokes) mark(itemDate(st), false);
  for (const p of S.photos) mark(photoDate(p), true);
  $('tl-marks').replaceChildren(...marks);
  $('tl-more-left').textContent = before ? `◂ ${before}` : '';
  $('tl-more-right').textContent = after ? `${after} ▸` : '';

  // Ticks and labels, spaced so they never crowd.
  const days = (axis.to - axis.from) / 864e5;
  const unit = days > 1100 ? 'year' : days > 120 ? 'month' : days > 24 ? 'week' : 'day';
  const ticks = [], cands = [];
  for (let t = periodStart(unit, axis.from); t <= axis.to; t = periodAdd(unit, t, 1)) {
    if (t < axis.from) continue;
    const tx = x(t), d = new Date(t);
    const tick = document.createElement('span');
    tick.className = 'tl-tick'; tick.style.left = `${tx}px`;
    ticks.push(tick);
    const yearStart = d.getMonth() === 0 && d.getDate() === 1;
    let text;
    if (unit === 'year' || (unit === 'month' && yearStart)) text = String(d.getFullYear());
    else if (unit === 'month') text = d.toLocaleDateString(loc(), { month: 'short' });
    else text = d.toLocaleDateString(loc(), { day: 'numeric', month: 'short' });
    cands.push({ tx, text, strong: unit !== 'year' && yearStart, rank: yearStart ? 0 : 1 });
  }
  const gap = unit === 'year' || unit === 'month' ? 32 : 48, placed = [];
  for (const c of cands.sort((p, q) => p.rank - q.rank)) {
    if (placed.some(px => Math.abs(px - c.tx) < gap)) continue;
    placed.push(c.tx);
    const lb = document.createElement('span');
    lb.className = `tl-label${c.strong ? ' strong' : ''}`;
    lb.style.left = `${c.tx}px`; lb.textContent = c.text;
    ticks.push(lb);
  }
  $('tl-ticks').replaceChildren(...ticks);

  placeBubbles(f, x1, x2, W);

  const posts = S.photos.filter(p => inRange(photoDate(p))).length;
  $('tl-readout').textContent = `${windowLabel(S.filter)} · ${t('posts', posts)}`;
}

// Date bubbles over the two handles; they merge into one when close together.
function bubbleText(t) { return unitText(S.filter ? S.filter.scale : S.tlScale, t); }
function put0(b, text, x, W) {
  b.hidden = false; b.textContent = text;
  const w = b.offsetWidth, left = clamp(x, w / 2, W - w / 2);
  b.style.left = `${left}px`; b.style.setProperty('--arrow', '50%');
}
function placeBubbles(f, x1, x2, W) {
  const b1 = $('tl-b1'), b2 = $('tl-b2');
  if (!S.filter) { put0(b1, t('everything'), (x1 + x2) / 2, W); b2.hidden = true; return; }
  const a = bubbleText(f.from), z = bubbleText(f.to - 1);
  const put = (b, text, x) => {
    b.hidden = false; b.textContent = text;
    const w = b.offsetWidth, left = clamp(x, w / 2, W - w / 2);
    b.style.left = `${left}px`;
    b.style.setProperty('--arrow', `${clamp(50 + (x - left) / w * 100, 12, 88)}%`);   // arrow still points at the handle
    return { l: left - w / 2, r: left + w / 2 };
  };
  if (a === z) { put(b1, a, (x1 + x2) / 2); b2.hidden = true; return; }
  const r1 = put(b1, a, x1), r2 = put(b2, z, x2);
  if (r1.r + 4 > r2.l) { put(b1, S.filter ? filterLabel(S.filter) : `${a}${t('rangeSep')}${z}`, (x1 + x2) / 2); b2.hidden = true; }
}

// Dragging: either handle, the window between them, or a tap on the line.
let sliderDrag = null, sliderFrame = 0;
function sliderTime(clientX) {
  const r = $('tl-slider').getBoundingClientRect(), PAD = 18;
  return axis.from + clamp((clientX - r.left - PAD) / Math.max(1, r.width - PAD * 2), 0, 1) * (axis.to - axis.from);
}
function applyWindowLive(from, to) {
  S.filter = windowFor(from, to);
  S.selected = null; S.selectedStroke = null;
  if (sliderFrame) return;
  sliderFrame = requestAnimationFrame(() => { sliderFrame = 0; renderAll(); });
}
$('tl-slider').addEventListener('pointerdown', e => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  const el = $('tl-slider');
  el.setPointerCapture(e.pointerId);
  const t = sliderTime(e.clientX);
  const f = S.filter || { from: snap(axis.from), to: snap(axis.to) };
  const h1 = $('tl-h1').getBoundingClientRect(), h2 = $('tl-h2').getBoundingClientRect();
  const d1 = Math.abs(e.clientX - (h1.left + h1.width / 2)), d2 = Math.abs(e.clientX - (h2.left + h2.width / 2));
  let kind;
  if (Math.min(d1, d2) <= 24) kind = d1 < d2 || (d1 === d2 && e.clientX < h1.left) ? 'start' : 'end';
  else if (t > f.from && t < f.to) kind = 'move';
  else kind = 'jump';
  sliderDrag = { id: e.pointerId, kind, t0: t, from0: f.from, to0: f.to, n: periodsBetween(f.from, f.to), moved: false };
  el.classList.add('dragging');
  if (kind === 'jump') {
    // Centre the window where you tapped, keeping its length.
    const from = snap(t - (f.to - f.from) / 2);
    sliderDrag.kind = 'move'; sliderDrag.t0 = t; sliderDrag.from0 = from; sliderDrag.to0 = periodAdd(S.tlScale, from, sliderDrag.n);
    applyWindowLive(sliderDrag.from0, sliderDrag.to0);
  }
});
$('tl-slider').addEventListener('pointermove', e => {
  const d = sliderDrag;
  if (!d || e.pointerId !== d.id) return;
  const t = sliderTime(e.clientX), sc = S.tlScale;
  let from = S.filter ? S.filter.from : d.from0, to = S.filter ? S.filter.to : d.to0;
  if (d.kind === 'start') from = Math.min(snap(t), periodAdd(sc, to, -1));
  else if (d.kind === 'end') to = Math.max(snap(t), periodAdd(sc, from, 1));
  else { from = snap(d.from0 + (t - d.t0)); to = periodAdd(sc, from, d.n); }
  d.moved = true;
  if (!S.filter || from !== S.filter.from || to !== S.filter.to) applyWindowLive(from, to);
});
function endSliderDrag(e) {
  const d = sliderDrag;
  if (!d || e.pointerId !== d.id) return;
  sliderDrag = null;
  $('tl-slider').classList.remove('dragging');
  if (S.filter && S.filter.from <= snap(axis.from) && S.filter.to >= snap(axis.to) && periodsBetween(axis.from, axis.to) > 1 && d.kind !== 'move') {
    // Stretched over the whole line: that's everything.
    const { lo, hi } = dataSpan();
    if (S.filter.from <= lo && S.filter.to > hi) S.filter = null;
  }
  setFilter(S.filter);
}
$('tl-slider').addEventListener('pointerup', endSliderDrag);
$('tl-slider').addEventListener('pointercancel', endSliderDrag);
// Keyboard: arrows move a handle by one step.
for (const [id, which] of [['tl-h1', 'start'], ['tl-h2', 'end']]) {
  $(id).addEventListener('keydown', e => {
    const dir = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    const sc = S.tlScale, f = S.filter || { from: snap(axis.from), to: snap(axis.to) };
    let { from, to } = f;
    if (which === 'start') from = Math.min(periodAdd(sc, periodStart(sc, from), dir), periodAdd(sc, to, -1));
    else to = Math.max(periodAdd(sc, snap(to), dir), periodAdd(sc, from, 1));
    setFilter(windowFor(from, to));
  });
}
window.addEventListener('resize', () => { if (!$('timeline').hidden) drawSlider(); });

function toggleTimeline(open = $('timeline').hidden) {
  $('timeline').hidden = !open;
  $('draw-tools').hidden = open || S.mode !== 'draw';
  axis = null;
  renderTimeline();
  showHint();
  placeToast();
}
$('tl-btn').addEventListener('click', () => toggleTimeline());
$('filter-pill').addEventListener('click', e => {
  if (e.target.closest('#filter-clear')) setFilter(null); else toggleTimeline(true);
});
$('tl-all').addEventListener('click', () => { axis = null; setFilter(null); });
$('tl-dates').addEventListener('click', () => {
  const open = $('tl-range').hidden;
  $('tl-range').hidden = !open;
  $('tl-dates').setAttribute('aria-expanded', String(open));
});
for (const b of $('tl-scales').children) {
  b.addEventListener('click', () => {
    const scale = b.dataset.scale;
    S.tlScale = scale;
    axis = null;
    // Re-snap the window to the new scale, keeping roughly the same time.
    if (S.filter) {
      const f = S.filter;
      let from = periodStart(scale, f.from), to = periodAdd(scale, periodStart(scale, f.to - 1), 1);
      if (scale !== 'year' && (f.to - f.from) > 3 * APPROX[scale] * AXIS_PERIODS[scale] / 4) {
        // Zooming in from a big window: start with the first period that has posts.
        const first = allDates().filter(d => d >= f.from && d < f.to).sort((a, b) => a - b)[0];
        from = periodStart(scale, first ?? f.from); to = periodAdd(scale, from, 1);
      }
      setFilter(windowFor(from, to));
    } else renderTimeline();
  });
}
function stepFilter(dir) {
  const sc = S.tlScale;
  if (!S.filter) { const from = periodStart(sc, Date.now()); setFilter(windowFor(from, periodAdd(sc, from, 1))); return; }
  const f = S.filter;
  const aligned = f.scale === sc && f.from === periodStart(sc, f.from) && f.to === periodStart(sc, f.to);
  if (aligned) {
    const n = periodsBetween(f.from, f.to), from = periodAdd(sc, f.from, dir * n);
    setFilter(windowFor(from, periodAdd(sc, from, n)));
  } else {
    const len = f.to - f.from;
    setFilter({ scale: 'day', from: f.from + dir * len, to: f.to + dir * len });
  }
}
$('tl-prev').addEventListener('click', () => stepFilter(-1));
$('tl-next').addEventListener('click', () => stepFilter(1));
function applyRange(changed) {
  const a = $('tl-from').value, b = $('tl-to').value;
  if (!a && !b) return;
  let from = new Date(`${a || b}T00:00`).getTime();
  let to = new Date(`${b || a}T00:00`).getTime();
  if (!Number.isFinite(from) || !Number.isFinite(to)) return;
  // Keep the range the right way round: move the other end to meet the one you changed.
  if (to < from) { if (changed === 'to') from = to; else to = from; }
  setFilter({ scale: 'day', from, to: periodAdd('day', to, 1) });
}
$('tl-from').addEventListener('change', () => applyRange('from'));
$('tl-to').addEventListener('change', () => applyRange('to'));

// ---------------------------------------------------------------------------
// Changing the date of a picture, note or line

let dateTarget = null;   // { kind: 'photo' | 'note' | 'stroke', item }
let dateOpenedAt = 0;
function openDateSheet(kind, item) {
  dateTarget = { kind, item };
  const attached = kind !== 'photo' && item.photo_id;
  $('date-what').textContent = t(kind === 'photo' && item.kind === 'video' ? 'dateOf_video' : `dateOf_${kind}`);
  $('date-input').value = toLocalInput(kind === 'photo' ? photoDate(item) : itemDate(item));
  $('date-hint').textContent = kind === 'photo'
    ? t('dateHintPhoto')
    : attached ? t('dateHintAttached') : '';
  $('date-reset').textContent = attached ? t('followPicture') : t('usePostingDate');
  $('date-reset').hidden = !item.taken_at;
  $('date-error').textContent = '';
  $('date-sheet').hidden = false;
  dateOpenedAt = performance.now();
}
function closeDateSheet() { $('date-sheet').hidden = true; dateTarget = null; }
async function saveDate(taken_at) {
  if (!dateTarget) return;
  const { kind, item } = dateTarget, before = item.taken_at || null;
  item.taken_at = taken_at;
  try {
    if (kind === 'photo') await api.updatePhoto(item.id, { taken_at });
    else if (kind === 'note') await api.updateNote(item.id, { taken_at });
    else await api.updateStroke(item.id, { taken_at });
    closeDateSheet();
    renderAll();
    if (kind === 'note' && !$('note-sheet').hidden) $('note-date').textContent = `📅 ${fmtDate(itemDate(item))}`;
    const d = kind === 'photo' ? photoDate(item) : itemDate(item);
    if (!inRange(d)) toast(t('datedOutside', fmtDate(d)), 3500);
  } catch (err) { item.taken_at = before; $('date-error').textContent = err.message; }
}
$('date-form').addEventListener('submit', e => {
  e.preventDefault();
  const iso = fromLocalInput($('date-input').value);
  if (!iso) { $('date-error').textContent = t('pickDate'); return; }
  saveDate(iso);
});
$('date-reset').addEventListener('click', () => saveDate(null));
$('date-cancel').addEventListener('click', closeDateSheet);
$('date-sheet').addEventListener('click', e => {
  if (e.target === $('date-sheet') && performance.now() - dateOpenedAt > 450) closeDateSheet();
});
$('item-date').addEventListener('click', () => {
  const st = S.selectedStroke && S.strokes.find(s => s.id === S.selectedStroke);
  if (st) { openDateSheet('stroke', st); return; }
  const p = S.selected && photoById(S.selected);
  if (p) openDateSheet('photo', p);
});
$('note-date').addEventListener('click', () => {
  if (noteTarget && noteTarget.note) openDateSheet('note', noteTarget.note);
});

// ---------------------------------------------------------------------------
// When was it taken? Read the date from the photo (EXIF) or video (mvhd).

async function photoTakenDate(file) {
  try {
    const v = new DataView(await file.slice(0, 512 * 1024).arrayBuffer());
    if (v.byteLength < 4 || v.getUint16(0) !== 0xFFD8) return null;          // JPEG only
    let off = 2;
    while (off + 10 < v.byteLength) {
      const marker = v.getUint16(off), size = v.getUint16(off + 2);
      if (marker === 0xFFDA) break;
      if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) {        // "Exif"
        const tiff = off + 10, le = v.getUint16(tiff) === 0x4949;
        const u16 = o => v.getUint16(tiff + o, le), u32 = o => v.getUint32(tiff + o, le);
        const tags = (ifd, want) => {
          const out = {}, n = u16(ifd);
          for (let i = 0; i < n; i++) {
            const e = ifd + 2 + i * 12, tag = u16(e);
            if (want.includes(tag)) out[tag] = { count: u32(e + 4), val: u32(e + 8) };
          }
          return out;
        };
        const text = t => {
          let str = '';
          for (let i = 0; i < Math.min(t.count, 20); i++) str += String.fromCharCode(v.getUint8(tiff + t.val + i));
          return str;
        };
        const ifd0 = tags(u32(4), [0x8769, 0x0132]);
        let raw = null;
        if (ifd0[0x8769]) { const ex = tags(ifd0[0x8769].val, [0x9003, 0x9004]); const t = ex[0x9003] || ex[0x9004]; if (t) raw = text(t); }
        if (!raw && ifd0[0x0132]) raw = text(ifd0[0x0132]);
        const m = raw && raw.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2})/);
        if (!m) return null;
        const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
        return d > ms('1990-01-01') && d < Date.now() + 86400000 ? d : null;
      }
      off += 2 + size;
    }
  } catch { /* no date */ }
  return null;
}

async function videoDate(file) {
  // MP4 / MOV files keep a creation time (seconds since 1904) in the "mvhd" box,
  // usually near the start or the end of the file.
  const scan = async (from, to) => {
    const b = new Uint8Array(await file.slice(from, to).arrayBuffer());
    for (let i = 0; i + 16 < b.length; i++) {
      if (b[i] === 0x6d && b[i + 1] === 0x76 && b[i + 2] === 0x68 && b[i + 3] === 0x64) {   // "mvhd"
        const dv = new DataView(b.buffer, b.byteOffset + i + 4);
        const secs = dv.getUint8(0) === 1 ? dv.getUint32(4) * 4294967296 + dv.getUint32(8) : dv.getUint32(4);
        const d = (secs - 2082844800) * 1000;
        if (d > ms('1990-01-01') && d < Date.now() + 86400000) return d;
        return null;
      }
    }
    return null;
  };
  try {
    const CHUNK = 4 * 1024 * 1024;
    return (await scan(0, CHUNK)) || (file.size > CHUNK ? await scan(Math.max(0, file.size - CHUNK), file.size) : null);
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// Pinning a new picture

let pending = null;   // { media, width, height, previewUrl }

$('file-input').addEventListener('change', async e => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const isVideo = (file.type || '').startsWith('video/') || /\.(mov|mp4|m4v|webm)$/i.test(file.name);
  try {
    pending = isVideo ? await prepareVideo(file)
      : await shrinkImage(file, api.mode === 'demo' ? 1000 : 1600, api.mode === 'demo' ? 0.7 : 0.85);
    $('upload-preview').hidden = isVideo;
    $('upload-video').hidden = !isVideo;
    if (isVideo) $('upload-video').src = pending.previewUrl; else $('upload-preview').src = pending.previewUrl;
    $('upload-caption').value = '';
    $('upload-error').textContent = '';
    const found = await (isVideo ? videoDate(file) : photoTakenDate(file));
    pending.detected = !!found;
    $('upload-date').value = toLocalInput(found || dateForNewThing() || Date.now());
    $('upload-date-hint').textContent = found
      ? t('dateFromFile', isVideo)
      : t('noDateInFile');
    $('upload-sheet').hidden = false;
  } catch (err) { toast(err.message, 4500); }
});

function shrinkImage(file, maxSide, quality) {
  return new Promise((resolve, reject) => {
    const src = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(src);
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      c.toBlob(blob => {
        if (!blob) { reject(new Error(t('couldntPrepare'))); return; }
        resolve({
          media: { blob, contentType: 'image/jpeg', ext: 'jpg', kind: 'image', poster: null },
          width: w, height: h, previewUrl: URL.createObjectURL(blob),
        });
      }, 'image/jpeg', quality);
    };
    img.onerror = () => { URL.revokeObjectURL(src); reject(new Error(t('notAPicture'))); };
    img.src = src;
  });
}

// Videos are uploaded as they are (phones already compress them). We read the
// size and grab a still frame to show on the board before it plays.
function prepareVideo(file) {
  if (file.size > MAX_VIDEO_MB * 1024 * 1024) {
    return Promise.reject(new Error(t('clipTooBig', Math.round(file.size / 1048576), MAX_VIDEO_MB)));
  }
  const ext = (file.name.match(/\.([a-z0-9]+)$/i) || [, 'mp4'])[1].toLowerCase();
  const contentType = file.type || (ext === 'mov' ? 'video/quicktime' : ext === 'webm' ? 'video/webm' : 'video/mp4');
  const previewUrl = URL.createObjectURL(file);
  return new Promise(resolve => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
    // iPhones only draw a frame once the clip plays, so play it silently, out of sight.
    Object.assign(v.style, { position: 'fixed', left: '-10px', top: '-10px', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none' });
    document.body.append(v);
    let done = false, grabbing = false;
    const finish = poster => {
      if (done) return;
      done = true;
      try { v.pause(); } catch { /* fine */ }
      const width = v.videoWidth || 1280, height = v.videoHeight || 720;
      v.removeAttribute('src'); v.load(); v.remove();
      resolve({
        media: { blob: file, contentType, ext, kind: 'video', poster },
        width, height, previewUrl,
      });
    };
    const grab = () => {
      if (grabbing || done || !v.videoWidth) return;
      grabbing = true;
      try {
        const scale = Math.min(1, 800 / Math.max(v.videoWidth, v.videoHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        c.toBlob(b => finish(b), 'image/jpeg', 0.8);
      } catch { finish(null); }
    };
    v.addEventListener('loadedmetadata', () => {
      v.currentTime = Math.min(0.5, (v.duration || 1) / 3);
      const pr = v.play();
      if (pr && pr.catch) pr.catch(() => { /* the seek may still give a frame */ });
    });
    v.addEventListener('seeked', grab);
    v.addEventListener('timeupdate', () => { if (v.currentTime > 0.1) grab(); });
    v.addEventListener('error', () => finish(null));   // still upload it; some phones can play what this browser can't
    setTimeout(() => finish(null), 8000);
    v.src = previewUrl;
  });
}

function closeUpload() {
  $('upload-sheet').hidden = true;
  $('upload-video').pause();
  $('upload-video').removeAttribute('src');
  if (pending) URL.revokeObjectURL(pending.previewUrl);
  pending = null;
}
$('upload-cancel').addEventListener('click', closeUpload);
$('upload-sheet').addEventListener('click', e => { if (e.target === $('upload-sheet')) closeUpload(); });

$('upload-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!pending) return;
  const btn = $('upload-go');
  busy(btn, true, pending.media.kind === 'video' ? t('uploadingVideo') : t('pinning'));
  try {
    // Pin it in the middle of what you're looking at, a little askew.
    const r = vpRect();
    const c = toWorld(r.left + r.width / 2, r.top + r.height / 2 - 20);
    const w = Math.min(r.width * 0.6, 340) / S.view.scale;
    const jitter = () => (Math.random() - 0.5) * 60 / S.view.scale;
    const row = await api.uploadPhoto(pending.media, {
      caption: $('upload-caption').value.trim(), width: pending.width, height: pending.height,
      x: r1(c.x + jitter()), y: r1(c.y + jitter()), w: r1(clamp(w, MIN_W, MAX_W)),
      rot: r1((Math.random() - 0.5) * 8),
      taken_at: fromLocalInput($('upload-date').value),
    });
    if (!photoById(row.id)) S.photos.push(row);
    closeUpload();
    setMode('move');
    S.selected = row.id;
    renderAll();
    showHint();
    toast(photoActive(row) ? t('pinned') : t('pinnedOutside', fmtDate(photoDate(row))), 3500);
  } catch (err) { $('upload-error').textContent = err.message; }
  finally { busy(btn, false); }
});

// ---------------------------------------------------------------------------
// Loading and saved changes from friends

// The board's name is what people typed; only the untouched default name is
// shown in the chosen language.
let rawTitle = null;
function shownTitle(title) {
  const name = (title || '').trim();
  return !name || name === BOARD_TITLE ? t('defaultTitle') : name;
}
function applyTitle(title) {
  rawTitle = title;
  const name = shownTitle(title);
  $('board-title').textContent = name;
  document.title = name;
}

async function loadTitle() {
  try { applyTitle(await api.getTitle()); } catch { /* keep the current name */ }
}

let renameOpenedAt = 0;
function openRename() {
  $('menu').hidden = true;
  $('rename-input').value = $('board-title').textContent;
  $('rename-error').textContent = '';
  $('rename-sheet').hidden = false;
  renameOpenedAt = performance.now();
  setTimeout(() => { $('rename-input').focus(); $('rename-input').select(); }, 50);
}
function closeRename() { $('rename-sheet').hidden = true; $('rename-input').blur(); }
$('board-title').addEventListener('click', openRename);
$('board-title').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRename(); } });
$('rename-board-btn').addEventListener('click', openRename);
$('rename-cancel').addEventListener('click', closeRename);
$('rename-sheet').addEventListener('click', e => {
  if (e.target === $('rename-sheet') && performance.now() - renameOpenedAt > 450) closeRename();
});
$('rename-form').addEventListener('submit', async e => {
  e.preventDefault();
  const title = $('rename-input').value.trim().slice(0, 60);
  if (!title) return;
  const btn = $('rename-save');
  busy(btn, true, t('saving'));
  try { await api.setTitle(title); applyTitle(title); closeRename(); toast(t('boardRenamed')); }
  catch (err) { $('rename-error').textContent = err.message; }
  finally { busy(btn, false); }
});

async function loadBoard(first) {
  loadTitle();
  try {
    const d = await api.loadBoard();
    S.photos = d.photos; S.notes = d.notes; S.strokes = d.strokes; S.comments = d.comments || [];
    S.loadedAt = Date.now();
    renderAll();
    if (first) {
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem('pinboard-view') || 'null'); } catch { /* fine */ }
      if (saved && Number.isFinite(saved.scale)) { S.view = saved; applyView(); } else fitAll();
    }
  } catch (err) { toast(t('couldntLoad', err.message), 4000); }
}

// Links to private pictures last an hour. Renew them quietly every so often,
// and straight away when coming back to the board after a while.
const RENEW_AFTER_MS = 40 * 60 * 1000;
let renewing = false;
async function renewLinks() {
  if (renewing || !me() || $('screen-board').hidden || !S.photos.length) return;
  renewing = true;
  try {
    const fresh = await api.renewUrls(S.photos.map(p => ({ ...p })));
    const byId = new Map(fresh.map(p => [p.id, p]));
    for (const p of S.photos) {
      const f = byId.get(p.id);
      if (f && f.url) { p.url = f.url; p.poster_url = f.poster_url; }
    }
    S.loadedAt = Date.now();
    for (const p of S.photos) if (photoEls.has(p.id)) fillPhoto(p);
  } catch { /* try again next time */ }
  finally { renewing = false; }
}
setInterval(() => { if (Date.now() - S.loadedAt > RENEW_AFTER_MS) renewLinks(); }, 60 * 1000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - S.loadedAt > RENEW_AFTER_MS) renewLinks();
});

// Make saving pictures and clips harder: no long-press or right-click menu on
// them. (Screenshots can't be blocked by any website.)
document.addEventListener('contextmenu', e => {
  if (e.target.closest('input, textarea')) return;
  if (e.target.closest('.viewport, .photo, img, video, #comments-thumb, .sheet')) e.preventDefault();
});
document.addEventListener('dragstart', e => { if (e.target.closest('img, video')) e.preventDefault(); });

const busyIds = () => new Set(g && g.photo && g.type !== 'pending' ? [g.photo.id] : []);

async function onChange(table, type, row, old) {
  if (table === 'board_settings') {
    if (row && row.title && row.title !== rawTitle) {
      applyTitle(row.title);
      if (row.updated_by && row.updated_by !== (me() && me().name)) toast(t('renamedBy', row.updated_by));
    }
    return;
  }
  if (table === 'photos') {
    if (type === 'DELETE') {
      S.photos = S.photos.filter(p => p.id !== old.id);
      S.notes = S.notes.filter(n => n.photo_id !== old.id);
      S.strokes = S.strokes.filter(s => s.photo_id !== old.id);
      S.comments = S.comments.filter(c => c.photo_id !== old.id);
      if (commentsFor === old.id) closeComments();
    } else if (type === 'INSERT') {
      if (photoById(row.id)) return;
      const full = await api.getPhoto(row.id);
      if (full && !photoById(full.id)) S.photos.push(full);
    } else {
      const p = photoById(row.id);
      if (!p || busyIds().has(p.id)) return;
      const { url, ...rest } = row;
      Object.assign(p, rest);
    }
  } else if (table === 'notes') {
    if (type === 'DELETE') S.notes = S.notes.filter(n => n.id !== old.id);
    else {
      if (g && g.type === 'note' && g.note.id === row.id) return;
      const n = S.notes.find(x => x.id === row.id);
      if (n) Object.assign(n, row); else S.notes.push(row);
    }
  } else if (table === 'comments') {
    if (type === 'DELETE') S.comments = S.comments.filter(c => c.id !== old.id);
    else if (!S.comments.some(c => c.id === row.id)) S.comments.push(row);
    if (commentsFor) renderComments();
  } else if (table === 'strokes') {
    const known = row && S.strokes.find(s => s.id === row.id);
    if (type === 'DELETE') S.strokes = S.strokes.filter(s => s.id !== old.id);
    else if (known) Object.assign(known, row);
    else if (!S.strokes.some(s => s.id === row.id)) {
      // our own new line may still be waiting for its id; don't draw it twice
      const mine = S.strokes.find(s => !s.id && s.author_name === row.author_name
        && JSON.stringify(s.points) === JSON.stringify(row.points));
      if (mine) mine.id = row.id; else S.strokes.push(row);
    }
  }
  renderSoon();
}

// ---------------------------------------------------------------------------
// Start-up and sign-in

async function boot() {
  applyStatic();
  document.title = shownTitle(null);
  for (const el of document.querySelectorAll('.board-title')) el.textContent = shownTitle(null);
  try {
    api = await createBackend();
  } catch {
    show('screen-login');
    $('login-error').textContent = t('cantReach');
    return;
  }
  if (api.mode === 'demo') {
    $('demo-banner').hidden = false;
    $('login-blurb').hidden = true;
    $('login-password').required = false;
  }
  if (PASSWORD_IS_NUMBER) $('login-password').setAttribute('inputmode', 'numeric');
  await api.init();
  api.onAuthChange((user, event) => {
    if (event === 'SIGNED_OUT') route();
  });
  route();
}

function route() {
  const u = me();
  if (!u) { show('screen-login'); return; }
  if (!u.name) { $('name-input').value = ''; show('screen-name'); return; }
  show('screen-board');
  setMode('move');
  loadBoard(true);
  unsubscribe();
  unsubscribe = api.subscribe(onChange, onLive);
}

$('login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('login-form').querySelector('.primary');
  $('login-error').textContent = '';
  busy(btn, true, t('signingIn'));
  try {
    await api.signIn($('login-password').value.trim());
    $('login-password').value = '';
    route();
  } catch (err) { $('login-error').textContent = err.message; }
  finally { busy(btn, false); }
});

$('name-form').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('name-input').value.trim();
  if (!name) return;
  const btn = $('name-form').querySelector('.primary');
  busy(btn, true, t('saving'));
  try { await api.setName(name); route(); }
  catch (err) { $('name-error').textContent = err.message; }
  finally { busy(btn, false); }
});

$('menu-btn').addEventListener('click', e => {
  e.stopPropagation();
  const m = $('menu');
  m.hidden = !m.hidden;
  const u = me();
  $('menu-who').textContent = u ? t('youAre', u.name) : '';
});
document.addEventListener('click', e => { if (!$('menu').contains(e.target)) $('menu').hidden = true; });
// Switch between English and Japanese.
function switchLanguage() {
  setLang(lang === 'ja' ? 'en' : 'ja');
  for (const el of document.querySelectorAll('.board-title')) el.textContent = shownTitle(null);
  applyTitle(rawTitle);
  for (const b of $('sizes').children) b.setAttribute('aria-label', t('pens')[+b.dataset.pen]);
  for (const b of $('swatches').children) b.setAttribute('aria-label', t('penColour', b.dataset.i18nAriaColor));
  if (me() && !$('screen-board').hidden) { renderAll(); showHint(); }
  if (!$('comments-sheet').hidden) renderComments();
  $('menu').hidden = true;
}
$('lang-btn').addEventListener('click', switchLanguage);
$('lang-login').addEventListener('click', switchLanguage);

$('rename-btn').addEventListener('click', () => { $('menu').hidden = true; $('name-input').value = me().name; show('screen-name'); });
$('refresh-btn').addEventListener('click', () => { $('menu').hidden = true; loadBoard(false); });
$('signout-btn').addEventListener('click', async () => {
  $('menu').hidden = true;
  unsubscribe();
  await api.signOut();
  route();
});

window.addEventListener('resize', () => applyView());

boot();
