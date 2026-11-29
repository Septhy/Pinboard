import { createBackend } from './backend.js';
import { BOARD_TITLE, PASSWORD_IS_NUMBER } from './config.js';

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
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function hashTilt(id, range) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) | 0;
  return ((Math.abs(h) % 1000) / 1000 * 2 - 1) * range;
}

function timeAgo(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString();
}

function busy(button, on, label) {
  if (on) { button.dataset.label = button.textContent; button.textContent = label || 'Working…'; }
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
  const sorted = [...S.photos].sort((a, b) => b.z - a.z);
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
  for (const p of S.photos) {
    const rad = Math.hypot(p.w, photoH(p)) * 0.6;
    add(p.x - rad, p.y - rad); add(p.x + rad, p.y + rad);
  }
  for (const n of S.notes) if (!n.photo_id) { add(n.x - 110, n.y - 20); add(n.x + 110, n.y + 120); }
  for (const s of S.strokes) if (!s.photo_id) for (const [x, y] of s.points) add(x, y);
  if (minX === Infinity) { S.view = { tx: r.width / 2, ty: r.height / 2, scale: 1 }; applyView(); return; }
  const bw = maxX - minX, bh = maxY - minY;
  const scale = clamp(Math.min((r.width - 40) / bw, (r.height - 220) / bh), MIN_SCALE, 1.5);
  S.view = {
    scale,
    tx: r.width / 2 - (minX + bw / 2) * scale,
    ty: (r.height - 60) / 2 + 20 - (minY + bh / 2) * scale,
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
  el.setAttribute('aria-label', `Note from ${n.author_name || 'someone'}: ${n.body}`);
  if (n.photo_id) { el.style.left = `${n.x * 100}%`; el.style.top = `${n.y * 100}%`; }
  else { el.style.left = `${n.x}px`; el.style.top = `${n.y}px`; }
  return el;
}

function makePhotoEl(p) {
  const root = document.createElement('div');
  root.className = 'photo';
  root.dataset.id = p.id;
  const frame = document.createElement('div'); frame.className = 'frame';
  let img;
  if (p.kind === 'video') {
    img = document.createElement('video');
    img.playsInline = true; img.loop = true; img.preload = 'metadata';
    // No download button, picture-in-picture or casting.
    img.setAttribute('controlslist', 'nodownload noplaybackrate noremoteplayback');
    img.disablePictureInPicture = true; img.setAttribute('disablepictureinpicture', '');
    img.disableRemotePlayback = true; img.setAttribute('disableremoteplayback', '');
    img.setAttribute('playsinline', '');
    if (p.poster_url) img.poster = p.poster_url;
    img.src = p.url;
    img.addEventListener('play', () => root.classList.add('playing'));
    img.addEventListener('pause', () => root.classList.remove('playing'));
  } else {
    img = document.createElement('img'); img.draggable = false;
    img.src = p.url;
  }
  img.setAttribute('aria-label', p.caption || (p.kind === 'video' ? 'Pinned video' : 'Pinned picture'));
  const svg = document.createElementNS(SVG, 'svg'); svg.setAttribute('class', 'ink-layer');
  svg.setAttribute('preserveAspectRatio', 'none');
  const notes = document.createElement('div'); notes.className = 'notes';
  const cap = document.createElement('div'); cap.className = 'cap';
  const ppin = document.createElement('div'); ppin.className = 'ppin';
  root.append(frame, img, svg, notes, cap, ppin);
  if (p.kind === 'video') {
    const play = document.createElement('div');
    play.className = 'play';
    play.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4l15 8-15 8z"/></svg>';
    root.insertBefore(play, svg);
  }
  const els = { root, frame, img, svg, notes, cap, ppin, url: p.url };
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
  if (e.url !== p.url && p.url) {
    // Signed links were renewed: swap them in without restarting a playing clip.
    if (p.kind !== 'video' || e.img.paused) e.img.src = p.url;
    if (p.kind === 'video' && p.poster_url) e.img.poster = p.poster_url;
    e.url = p.url;
  }
  e.svg.setAttribute('viewBox', `0 0 1000 ${1000 * p.height / p.width}`);
  e.svg.replaceChildren(...S.strokes.filter(s => s.photo_id === p.id).map(strokeEl));
  e.notes.replaceChildren(...S.notes.filter(n => n.photo_id === p.id).map(stickyEl));
  e.cap.textContent = p.caption || '';
  const sm = document.createElement('small');
  sm.textContent = `${p.author_name || 'someone'} · ${timeAgo(p.created_at)}`;
  e.cap.append(sm);
  e.root.querySelectorAll('.cbadge').forEach(b => b.remove());
  const nComments = commentCount(p.id);
  if (nComments) {
    const b = document.createElement('div');
    b.className = 'cbadge';
    b.dataset.photo = p.id;
    b.textContent = `💬 ${nComments}`;
    b.setAttribute('role', 'button');
    b.setAttribute('aria-label', `${nComments} comment${nComments === 1 ? '' : 's'}`);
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
  const sorted = [...S.photos].sort((a, b) => a.z - b.z);
  const keep = new Set(sorted.map(p => p.id));
  for (const [id, e] of photoEls) if (!keep.has(id)) { e.root.remove(); photoEls.delete(id); }
  sorted.forEach((p, i) => { fillPhoto(p); photoEls.get(p.id).root.style.zIndex = String(i + 1); });
  $('board-ink').replaceChildren(...S.strokes.filter(s => !s.photo_id).map(strokeEl));
  $('board-notes').replaceChildren(...S.notes.filter(n => !n.photo_id).map(stickyEl));
  $('empty').hidden = S.photos.length + S.notes.length + S.strokes.length > 0;
  updateSelectionBar();
  updateUndo();
}

// ---------------------------------------------------------------------------
// Selecting a picture

function select(id) {
  if (S.selected === id) return;
  const prev = S.selected;
  S.selected = id;
  for (const pid of [prev, id]) { const p = pid && photoById(pid); if (p) fillPhoto(p); }
  updateSelectionBar();
  showHint();
}

function updateSelectionBar() {
  const p = S.selected && photoById(S.selected);
  if (!p) { S.selected = null; $('photo-bar').hidden = true; return; }
  $('photo-bar').hidden = false;
  $('photo-bar-info').textContent = `${p.caption ? `“${p.caption}” · ` : ''}${p.author_name || 'someone'}`;
  $('photo-delete').hidden = !isMine(p);
  const n = commentCount(p.id);
  $('photo-comments').textContent = n ? `💬 ${n}` : '💬 Comment';
}

$('photo-delete').addEventListener('click', async () => {
  const p = S.selected && photoById(S.selected);
  if (!p || !confirm('Delete this picture with its notes and drawings?')) return;
  try {
    await api.deletePhoto(p);
    S.photos = S.photos.filter(x => x.id !== p.id);
    S.notes = S.notes.filter(n => n.photo_id !== p.id);
    S.strokes = S.strokes.filter(s => s.photo_id !== p.id);
    S.comments = S.comments.filter(c => c.photo_id !== p.id);
    S.selected = null;
    renderAll();
    toast('Picture removed.');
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
  e.root.dataset.mover = String(msg.by || 'Someone').slice(0, 40);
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
  catch (err) { toast(`Couldn’t save the move: ${err.message}`, 4000); }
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
  if (S.mode === 'move') {
    select(gest.photo ? gest.photo.id : null);
    if (gest.photo && gest.photo.kind === 'video' && !gest.handle) toggleVideo(gest.photo);
  }
}

function toggleVideo(p) {
  const v = photoEls.get(p.id) && photoEls.get(p.id).img;
  if (!v) return;
  if (v.paused) {
    for (const [, e] of photoEls) if (e.img !== v && e.img.tagName === 'VIDEO') e.img.pause();
    v.muted = false;
    v.play().catch(() => { v.muted = true; v.play().catch(() => toast('This phone can’t play that clip.', 3500)); });
  } else v.pause();
}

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
  try {
    const saved = await api.addStroke({ photo_id, points, color, width });
    local.id = saved.id;
  } catch (err) {
    S.strokes = S.strokes.filter(x => x !== local);
    renderSoon();
    toast(`Couldn’t save that line: ${err.message}`, 4000);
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
  b.setAttribute('aria-label', `Pen colour ${color}`);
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
  b.setAttribute('aria-label', ['Thin pen', 'Medium pen', 'Thick pen'][i]);
  b.setAttribute('aria-pressed', String(size === S.inkSize));
  b.addEventListener('click', () => {
    S.inkSize = size;
    for (const x of $('sizes').children) x.setAttribute('aria-pressed', String(x === b));
  });
  $('sizes').append(b);
});

// ---------------------------------------------------------------------------
// Modes

const HINTS = {
  move: 'Drag to look around · pinch to zoom · tap a picture to resize it, tap a video to play it',
  selected: 'Drag to move · drag a corner or pinch to resize · 💬 to comment',
  note: 'Tap anywhere to stick a note',
  draw: 'Draw with one finger · two fingers to move around',
};
let hintTimer;
function showHint() {
  const key = S.mode === 'move' && S.selected ? 'selected' : S.mode;
  $('hint').textContent = HINTS[key];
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
  if (mode !== 'move') select(null);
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
  $('note-save').textContent = note ? 'Save' : 'Pin note';
  $('note-delete').hidden = !(note && mine);
  $('note-cancel').textContent = mine ? 'Cancel' : 'Close';
  $('note-author').textContent = note
    ? `${note.author_name || 'someone'} · ${timeAgo(note.created_at || new Date().toISOString())}`
    : (at.photo_id ? 'New note on this picture' : 'New note on the board');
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
  busy(btn, true, 'Saving…');
  try {
    if (noteTarget.note) {
      const n = noteTarget.note;
      await api.updateNote(n.id, { body, color: noteColor });
      n.body = body; n.color = noteColor;
    } else {
      const saved = await api.addNote({ ...noteTarget.at, body, color: noteColor });
      if (!S.notes.some(n => n.id === saved.id)) S.notes.push(saved);
    }
    renderAll();
    closeNoteSheet();
  } catch (err) { toast(`Couldn’t save the note: ${err.message}`, 4000); }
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
  catch (err) { Object.assign(n, before); renderAll(); toast(`Couldn’t move the note: ${err.message}`, 4000); }
}

// ---------------------------------------------------------------------------
// Comments under a picture or clip

let commentsFor = null;          // photo id whose comments are open
let commentsOpenedAt = 0;

function openComments(p) {
  commentsFor = p.id;
  $('comments-thumb').src = p.kind === 'video' ? (p.poster_url || '') : (p.url || '');
  $('comments-caption').textContent = p.caption || (p.kind === 'video' ? 'Video' : 'Picture');
  $('comments-meta').textContent = `Pinned by ${p.author_name || 'someone'} · ${timeAgo(p.created_at)}`;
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
    who.textContent = c.author_name || 'someone';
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
      del.type = 'button'; del.className = 'del'; del.textContent = 'Delete';
      del.addEventListener('click', () => deleteComment(c));
      li.append(del);
    }
    return li;
  }));
  $('comments-empty').hidden = items.length > 0;
  if (nearBottom) list.scrollTop = list.scrollHeight;
}

async function deleteComment(c) {
  if (!confirm('Delete your comment?')) return;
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
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('comment-form').requestSubmit(); }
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
  } catch (err) { toast(`Couldn’t send: ${err.message}`, 4500); }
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
        if (!blob) { reject(new Error('Could not prepare that picture.')); return; }
        resolve({
          media: { blob, contentType: 'image/jpeg', ext: 'jpg', kind: 'image', poster: null },
          width: w, height: h, previewUrl: URL.createObjectURL(blob),
        });
      }, 'image/jpeg', quality);
    };
    img.onerror = () => { URL.revokeObjectURL(src); reject(new Error('That file isn’t a picture this browser can open.')); };
    img.src = src;
  });
}

// Videos are uploaded as they are (phones already compress them). We read the
// size and grab a still frame to show on the board before it plays.
function prepareVideo(file) {
  if (file.size > MAX_VIDEO_MB * 1024 * 1024) {
    return Promise.reject(new Error(`That clip is ${Math.round(file.size / 1048576)} MB; the limit is ${MAX_VIDEO_MB} MB. Try a shorter clip.`));
  }
  const ext = (file.name.match(/\.([a-z0-9]+)$/i) || [, 'mp4'])[1].toLowerCase();
  const contentType = file.type || (ext === 'mov' ? 'video/quicktime' : ext === 'webm' ? 'video/webm' : 'video/mp4');
  const previewUrl = URL.createObjectURL(file);
  return new Promise(resolve => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    let done = false;
    const finish = poster => {
      if (done) return;
      done = true;
      resolve({
        media: { blob: file, contentType, ext, kind: 'video', poster },
        width: v.videoWidth || 1280, height: v.videoHeight || 720, previewUrl,
      });
    };
    v.addEventListener('loadedmetadata', () => { v.currentTime = Math.min(0.5, (v.duration || 1) / 3); });
    v.addEventListener('seeked', () => {
      try {
        const scale = Math.min(1, 800 / Math.max(v.videoWidth, v.videoHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        c.toBlob(b => finish(b), 'image/jpeg', 0.8);
      } catch { finish(null); }
    });
    v.addEventListener('error', () => finish(null));   // still upload it; some phones can play what this browser can't
    setTimeout(() => finish(null), 6000);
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
  busy(btn, true, pending.media.kind === 'video' ? 'Uploading video…' : 'Pinning…');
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
    });
    if (!photoById(row.id)) S.photos.push(row);
    closeUpload();
    setMode('move');
    S.selected = row.id;
    renderAll();
    showHint();
    toast('Pinned!');
  } catch (err) { $('upload-error').textContent = err.message; }
  finally { busy(btn, false); }
});

// ---------------------------------------------------------------------------
// Loading and saved changes from friends

function applyTitle(title) {
  const t = (title || BOARD_TITLE).trim() || BOARD_TITLE;
  $('board-title').textContent = t;
  document.title = t;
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
  busy(btn, true, 'Saving…');
  try { await api.setTitle(title); applyTitle(title); closeRename(); toast('Board renamed.'); }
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
  } catch (err) { toast(`Couldn’t load the board: ${err.message}`, 4000); }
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
    if (row && row.title && row.title !== $('board-title').textContent) {
      applyTitle(row.title);
      if (row.updated_by && row.updated_by !== (me() && me().name)) toast(`${row.updated_by} renamed the board.`);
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
    if (type === 'DELETE') S.strokes = S.strokes.filter(s => s.id !== old.id);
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
  document.title = BOARD_TITLE;
  for (const el of document.querySelectorAll('.board-title')) el.textContent = BOARD_TITLE;
  $('board-title').textContent = BOARD_TITLE;
  try {
    api = await createBackend();
  } catch {
    show('screen-login');
    $('login-error').textContent = 'Could not reach the board. Check your connection and reload.';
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
  busy(btn, true, 'Signing in…');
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
  busy(btn, true, 'Saving…');
  try { await api.setName(name); route(); }
  catch (err) { $('name-error').textContent = err.message; }
  finally { busy(btn, false); }
});

$('menu-btn').addEventListener('click', e => {
  e.stopPropagation();
  const m = $('menu');
  m.hidden = !m.hidden;
  const u = me();
  $('menu-who').textContent = u ? `You’re ${u.name}` : '';
});
document.addEventListener('click', e => { if (!$('menu').contains(e.target)) $('menu').hidden = true; });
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
