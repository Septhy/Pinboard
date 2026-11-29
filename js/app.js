import { createBackend } from './backend.js';
import { BOARD_TITLE } from './config.js';

const $ = id => document.getElementById(id);
const NOTE_COLORS = { yellow: '#fff59d', pink: '#f8bbd0', blue: '#b3e5fc', green: '#c5e1a5', orange: '#ffcc80' };
const INK_COLORS = ['#e53935', '#1e88e5', '#43a047', '#fdd835', '#ffffff', '#111111'];
const INK_SIZES = [0.006, 0.012, 0.024];   // fraction of the photo's width
const MOVE_SLOP = 8;                        // px a finger may wobble before it counts as a drag

let api;
let photos = [];
let photosLoadedAt = 0;
let unsubscribe = () => {};

// ---------------------------------------------------------------------------
// Small helpers

function show(screenId) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== screenId;
}

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function tiltFor(id, range = 4) {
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

function me() { return api.user(); }

// ---------------------------------------------------------------------------
// Start-up and sign-in

async function boot() {
  document.title = BOARD_TITLE;
  for (const el of document.querySelectorAll('.board-title')) el.textContent = BOARD_TITLE;
  try {
    api = await createBackend();
  } catch (e) {
    show('screen-login');
    $('login-error').textContent = 'Could not reach the board. Check your connection and reload.';
    return;
  }
  if (api.mode === 'demo') {
    $('demo-banner').hidden = false;
    $('login-blurb').hidden = true;
    $('login-pw-row').hidden = true;
    $('login-password').required = false;
    $('forgot-btn').hidden = true;
  }
  await api.init();
  api.onAuthChange((user, event) => {
    if (event === 'PASSWORD_RECOVERY' || event === 'SIGNED_OUT') route();
  });
  route();
}

function route() {
  const u = me();
  if (!u) { closeViewer(); show('screen-login'); return; }
  if (api.needsPassword) { show('screen-setpw'); return; }
  if (!u.name) { $('name-input').value = ''; show('screen-name'); return; }
  show('screen-board');
  loadBoard();
  unsubscribe();
  unsubscribe = api.subscribe(onLiveChange);
}

$('login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = e.submitter || $('login-form').querySelector('.primary');
  $('login-error').textContent = '';
  busy(btn, true, 'Signing in…');
  try {
    await api.signIn($('login-email').value.trim(), $('login-password').value);
    route();
  } catch (err) {
    $('login-error').textContent = err.message;
  } finally { busy(btn, false); }
});

$('forgot-btn').addEventListener('click', async () => {
  const email = $('login-email').value.trim();
  if (!email) { $('login-error').textContent = 'Type your email first, then tap “Forgot password?”.'; return; }
  try {
    await api.sendReset(email);
    $('login-error').textContent = '';
    toast('If that email is a member, a reset link is on its way.', 4000);
  } catch (err) { $('login-error').textContent = err.message; }
});

$('setpw-form').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('setpw-form').querySelector('.primary');
  busy(btn, true, 'Saving…');
  try {
    await api.setPassword($('setpw-input').value);
    history.replaceState(null, '', location.pathname);
    route();
  } catch (err) { $('setpw-error').textContent = err.message; }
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

// ---------------------------------------------------------------------------
// Menu

$('menu-btn').addEventListener('click', e => {
  e.stopPropagation();
  const m = $('menu');
  m.hidden = !m.hidden;
  const u = me();
  $('menu-who').textContent = u ? `Signed in as ${u.name}${u.email ? ` (${u.email})` : ''}` : '';
});
document.addEventListener('click', e => { if (!$('menu').contains(e.target)) $('menu').hidden = true; });
$('rename-btn').addEventListener('click', () => {
  $('menu').hidden = true;
  $('name-input').value = me().name;
  show('screen-name');
});
$('refresh-btn').addEventListener('click', () => { $('menu').hidden = true; loadBoard(); });
$('signout-btn').addEventListener('click', async () => {
  $('menu').hidden = true;
  unsubscribe();
  await api.signOut();
  route();
});

// ---------------------------------------------------------------------------
// The board

async function loadBoard() {
  try {
    photos = await api.listPhotos();
    photosLoadedAt = Date.now();
    renderBoard();
  } catch (err) { toast(`Couldn’t load the board: ${err.message}`, 4000); }
}

function renderBoard() {
  const grid = $('grid');
  grid.textContent = '';
  $('empty').hidden = photos.length > 0;
  for (const p of photos) {
    const card = document.createElement('button');
    card.className = 'polaroid';
    card.style.setProperty('--tilt', `${tiltFor(p.id)}deg`);
    card.setAttribute('aria-label', `Open picture${p.caption ? `: ${p.caption}` : ''}`);

    const pin = document.createElement('div');
    pin.className = 'pin';
    const img = document.createElement('img');
    img.src = p.url; img.alt = p.caption || 'Pinned picture'; img.loading = 'lazy';
    const cap = document.createElement('div');
    cap.className = 'cap'; cap.textContent = p.caption || ' ';
    const by = document.createElement('div');
    by.className = 'by'; by.textContent = `${p.author_name || 'someone'} · ${timeAgo(p.created_at)}`;
    card.append(pin, img, cap, by);
    if (p.noteCount) {
      const b = document.createElement('div');
      b.className = 'badge';
      b.textContent = `${p.noteCount} note${p.noteCount === 1 ? '' : 's'}`;
      card.append(b);
    }
    card.addEventListener('click', () => openViewer(p));
    grid.append(card);
  }
}

// Signed links to private photos expire, so refresh when coming back later.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && me() && !$('screen-board').hidden
      && Date.now() - photosLoadedAt > 60 * 60 * 1000) loadBoard();
});

// ---------------------------------------------------------------------------
// Pinning a new picture

let pending = null;   // { blob, width, height, previewUrl }

$('file-input').addEventListener('change', async e => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    pending = await shrinkImage(file, api.mode === 'demo' ? 1000 : 1600, api.mode === 'demo' ? 0.7 : 0.85);
    $('upload-preview').src = pending.previewUrl;
    $('upload-caption').value = '';
    $('upload-error').textContent = '';
    $('upload-sheet').hidden = false;
  } catch (err) { toast(err.message, 4000); }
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
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);   // transparent PNGs get a white back
      ctx.drawImage(img, 0, 0, w, h);
      c.toBlob(blob => {
        if (!blob) { reject(new Error('Could not prepare that picture.')); return; }
        resolve({ blob, width: w, height: h, previewUrl: URL.createObjectURL(blob) });
      }, 'image/jpeg', quality);
    };
    img.onerror = () => { URL.revokeObjectURL(src); reject(new Error('That file isn’t a picture this browser can open.')); };
    img.src = src;
  });
}

function closeUpload() {
  $('upload-sheet').hidden = true;
  if (pending) URL.revokeObjectURL(pending.previewUrl);
  pending = null;
}
$('upload-cancel').addEventListener('click', closeUpload);
$('upload-sheet').addEventListener('click', e => { if (e.target === $('upload-sheet')) closeUpload(); });

$('upload-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!pending) return;
  const btn = $('upload-go');
  busy(btn, true, 'Pinning…');
  try {
    await api.uploadPhoto(pending.blob, {
      caption: $('upload-caption').value.trim(), width: pending.width, height: pending.height,
    });
    closeUpload();
    await loadBoard();
    toast('Pinned!');
  } catch (err) { $('upload-error').textContent = err.message; }
  finally { busy(btn, false); }
});

// ---------------------------------------------------------------------------
// Viewer: looking, notes and drawing

const view = {
  photo: null, notes: [], strokes: [], mode: 'look',
  inkColor: INK_COLORS[0], inkSize: INK_SIZES[1],
  w: 0, h: 0, myStrokeIds: [],
};

async function openViewer(photo) {
  view.photo = photo;
  view.notes = []; view.strokes = []; view.myStrokeIds = [];
  $('viewer-caption').textContent = photo.caption || 'Untitled';
  $('viewer-meta').textContent = `Pinned by ${photo.author_name || 'someone'} · ${timeAgo(photo.created_at)}`;
  $('viewer-delete').hidden = photo.author_id !== me().id;
  $('notes-layer').textContent = '';
  setMode('look');
  $('viewer').hidden = false;
  history.pushState({ viewer: true }, '');

  const img = $('viewer-img');
  img.src = photo.url;
  img.alt = photo.caption || 'Pinned picture';
  await (img.complete && img.naturalWidth ? Promise.resolve() : new Promise(r => { img.onload = img.onerror = r; }));
  if (view.photo !== photo) return;
  layoutStage();
  try {
    const d = await api.loadDetail(photo.id);
    if (view.photo !== photo) return;
    view.notes = d.notes; view.strokes = d.strokes;
    renderNotes(); drawInk();
  } catch (err) { toast(`Couldn’t load notes: ${err.message}`, 4000); }
}

function closeViewer(fromHistory) {
  if ($('viewer').hidden) return;
  $('viewer').hidden = true;
  $('note-sheet').hidden = true;
  const changed = view.photo;
  view.photo = null;
  if (!fromHistory && history.state && history.state.viewer) history.back();
  if (changed) {
    // keep the note count badge up to date without a full reload
    const p = photos.find(x => x.id === changed.id);
    if (p) { p.noteCount = view.notes.length; renderBoard(); }
  }
}
$('viewer-close').addEventListener('click', () => closeViewer());
// Android back button / iOS swipe-back closes the picture instead of leaving the site.
window.addEventListener('popstate', () => closeViewer(true));

$('viewer-delete').addEventListener('click', async () => {
  const p = view.photo;
  if (!p || !confirm('Delete this picture with all its notes and drawings?')) return;
  try {
    await api.deletePhoto(p);
    photos = photos.filter(x => x.id !== p.id);
    closeViewer();
    renderBoard();
    toast('Picture removed.');
  } catch (err) { toast(err.message, 4000); }
});

function layoutStage() {
  const img = $('viewer-img');
  const wrap = $('stage-wrap');
  const nw = img.naturalWidth || view.photo.width || 4, nh = img.naturalHeight || view.photo.height || 3;
  const availW = wrap.clientWidth - 20, availH = wrap.clientHeight - 12;
  const scale = Math.min(availW / nw, availH / nh);
  view.w = Math.max(1, Math.floor(nw * scale));
  view.h = Math.max(1, Math.floor(nh * scale));
  const stage = $('stage');
  stage.style.width = `${view.w}px`;
  stage.style.height = `${view.h}px`;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const c = $('ink');
  c.width = Math.round(view.w * dpr);
  c.height = Math.round(view.h * dpr);
  c.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
  drawInk();
}
window.addEventListener('resize', () => { if (view.photo) layoutStage(); });

// --- modes
const HINTS = {
  look: 'Tap a note to read it.',
  note: 'Tap the picture to pin a note. Drag your own notes to move them.',
  draw: 'Draw with your finger.',
};
function setMode(mode) {
  view.mode = mode;
  $('viewer').dataset.mode = mode;
  for (const b of document.querySelectorAll('.mode')) {
    const on = b.dataset.mode === mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  }
  $('draw-tools').hidden = mode !== 'draw';
  $('hint').textContent = HINTS[mode];
  if (view.photo) requestAnimationFrame(layoutStage);   // toolbar height changes the space
  updateUndo();
}
for (const b of document.querySelectorAll('.mode')) b.addEventListener('click', () => setMode(b.dataset.mode));

// --- drawing tools
for (const color of INK_COLORS) {
  const b = document.createElement('button');
  b.style.background = color;
  b.setAttribute('aria-label', `Pen colour ${color}`);
  b.setAttribute('aria-pressed', String(color === view.inkColor));
  b.addEventListener('click', () => {
    view.inkColor = color;
    for (const x of $('swatches').children) x.setAttribute('aria-pressed', String(x === b));
  });
  $('swatches').append(b);
}
INK_SIZES.forEach((size, i) => {
  const b = document.createElement('button');
  const dot = document.createElement('span');
  dot.style.width = dot.style.height = `${6 + i * 6}px`;
  b.append(dot);
  b.setAttribute('aria-label', ['Thin pen', 'Medium pen', 'Thick pen'][i]);
  b.setAttribute('aria-pressed', String(size === view.inkSize));
  b.addEventListener('click', () => {
    view.inkSize = size;
    for (const x of $('sizes').children) x.setAttribute('aria-pressed', String(x === b));
  });
  $('sizes').append(b);
});

function myLastStroke() {
  const mine = view.strokes.filter(s => s.author_id === me().id);
  return mine[mine.length - 1];
}
function updateUndo() { $('undo-btn').disabled = !myLastStroke(); }

$('undo-btn').addEventListener('click', async () => {
  const s = myLastStroke();
  if (!s) return;
  view.strokes = view.strokes.filter(x => x !== s);
  drawInk(); updateUndo();
  if (s.id) {
    try { await api.deleteStroke(s.id); }
    catch (err) { view.strokes.push(s); drawInk(); updateUndo(); toast(err.message, 4000); }
  }
});

function strokePath(ctx, s) {
  const pts = s.points;
  if (!pts.length) return;
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = Math.max(1, s.width * view.w);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const X = p => p[0] * view.w, Y = p => p[1] * view.h;
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(X(pts[0]), Y(pts[0]), ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(X(pts[0]), Y(pts[0]));
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (X(pts[i]) + X(pts[i + 1])) / 2, my = (Y(pts[i]) + Y(pts[i + 1])) / 2;
    ctx.quadraticCurveTo(X(pts[i]), Y(pts[i]), mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(X(last), Y(last));
  ctx.stroke();
}

let live = null;   // the line being drawn right now
function drawInk() {
  const ctx = $('ink').getContext('2d');
  ctx.clearRect(0, 0, view.w, view.h);
  for (const s of view.strokes) strokePath(ctx, s);
  if (live) strokePath(ctx, live);
}

function stagePoint(e) {
  const r = $('stage').getBoundingClientRect();
  return [
    Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
    Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
  ];
}
const round4 = v => Math.round(v * 10000) / 10000;

const stage = $('stage');
let tapStart = null;

stage.addEventListener('pointerdown', e => {
  if (e.target.closest('.sticky')) return;
  if (view.mode === 'draw') {
    if (live) return;                       // ignore a second finger
    e.preventDefault();
    stage.setPointerCapture(e.pointerId);
    live = { pointerId: e.pointerId, points: [stagePoint(e)], color: view.inkColor, width: view.inkSize };
    drawInk();
  } else if (view.mode === 'note') {
    tapStart = { x: e.clientX, y: e.clientY, id: e.pointerId };
  }
});

stage.addEventListener('pointermove', e => {
  if (!live || e.pointerId !== live.pointerId) return;
  const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  for (const ev of (events.length ? events : [e])) {
    const p = stagePoint(ev);
    const prev = live.points[live.points.length - 1];
    if (Math.hypot((p[0] - prev[0]) * view.w, (p[1] - prev[1]) * view.h) >= 1.5) live.points.push(p);
  }
  drawInk();
});

async function finishStroke(e) {
  if (!live || e.pointerId !== live.pointerId) return;
  const s = live;
  live = null;
  const stroke = {
    photo_id: view.photo.id,
    points: s.points.slice(0, 4000).map(p => [round4(p[0]), round4(p[1])]),
    color: s.color, width: s.width,
  };
  const local = { ...stroke, author_id: me().id };
  view.strokes.push(local);
  drawInk(); updateUndo();
  try {
    const saved = await api.addStroke(stroke);
    local.id = saved.id;
  } catch (err) {
    view.strokes = view.strokes.filter(x => x !== local);
    drawInk(); updateUndo();
    toast(`Couldn’t save that line: ${err.message}`, 4000);
  }
}
stage.addEventListener('pointerup', finishStroke);
stage.addEventListener('pointercancel', e => { if (live && e.pointerId === live.pointerId) { live = null; drawInk(); } });

stage.addEventListener('pointerup', e => {
  if (view.mode !== 'note' || !tapStart || tapStart.id !== e.pointerId) return;
  const moved = Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y);
  tapStart = null;
  if (moved > MOVE_SLOP || e.target.closest('.sticky')) return;
  const [x, y] = stagePoint(e);
  openNoteSheet(null, { x, y });
});

// --- notes on the picture
function renderNotes() {
  const layer = $('notes-layer');
  layer.textContent = '';
  for (const n of view.notes) layer.append(stickyEl(n));
}

function stickyEl(n) {
  const el = document.createElement('button');
  el.className = 'sticky';
  el.dataset.id = n.id || '';
  el.textContent = n.body;
  el.style.left = `${n.x * 100}%`;
  el.style.top = `${n.y * 100}%`;
  el.style.background = NOTE_COLORS[n.color] || NOTE_COLORS.yellow;
  el.style.setProperty('--tilt', `${tiltFor(n.id || n.body, 5)}deg`);
  el.setAttribute('aria-label', `Note from ${n.author_name || 'someone'}: ${n.body}`);
  attachNoteGestures(el, n);
  return el;
}

function attachNoteGestures(el, n) {
  let start = null, dragging = false;
  el.addEventListener('pointerdown', e => {
    if (view.mode === 'draw') return;
    e.stopPropagation();
    start = { x: e.clientX, y: e.clientY, nx: n.x, ny: n.y, id: e.pointerId };
    dragging = false;
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener('pointermove', e => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    const mine = n.author_id === me().id;
    if (!dragging && mine && view.mode === 'note' && Math.hypot(dx, dy) > MOVE_SLOP) {
      dragging = true; el.classList.add('dragging');
    }
    if (dragging) {
      n.x = Math.min(1, Math.max(0, start.nx + dx / view.w));
      n.y = Math.min(1, Math.max(0, start.ny + dy / view.h));
      el.style.left = `${n.x * 100}%`;
      el.style.top = `${n.y * 100}%`;
    }
  });
  const end = async e => {
    if (!start || e.pointerId !== start.id) return;
    const s = start;
    start = null;
    if (!dragging) {
      if (e.type === 'pointerup') openNoteSheet(n);
      return;
    }
    dragging = false;
    el.classList.remove('dragging');
    if (!n.id) return;
    try { await api.updateNote(n.id, { x: round4(n.x), y: round4(n.y) }); }
    catch (err) {
      n.x = s.nx; n.y = s.ny;
      el.style.left = `${n.x * 100}%`; el.style.top = `${n.y * 100}%`;
      toast(`Couldn’t move the note: ${err.message}`, 4000);
    }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  // Keyboard users: Enter/Space fires click without pointer events.
  el.addEventListener('click', e => { if (e.detail === 0) openNoteSheet(n); });
}

// --- the note sheet (write a new note, or read / edit / delete one)
let noteTarget = null;   // { note } for an existing note, or { at: {x,y} } for a new one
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
  const mine = !note || note.author_id === me().id;
  const ta = $('note-text');
  ta.value = note ? note.body : '';
  ta.readOnly = !mine;
  $('note-colors').hidden = !mine;
  $('note-save').hidden = !mine;
  $('note-save').textContent = note ? 'Save' : 'Pin note';
  $('note-delete').hidden = !(note && mine);
  $('note-cancel').textContent = mine ? 'Cancel' : 'Close';
  $('note-author').textContent = note
    ? `${note.author_name || 'someone'} · ${timeAgo(note.created_at || new Date().toISOString())}` : 'New note';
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
  if (!body || !noteTarget || !view.photo) return;
  const btn = $('note-save');
  busy(btn, true, 'Saving…');
  try {
    if (noteTarget.note) {
      const n = noteTarget.note;
      await api.updateNote(n.id, { body, color: noteColor });
      n.body = body; n.color = noteColor;
    } else {
      const saved = await api.addNote({
        photo_id: view.photo.id, x: round4(noteTarget.at.x), y: round4(noteTarget.at.y), body, color: noteColor,
      });
      if (!view.notes.some(n => n.id === saved.id)) view.notes.push(saved);
    }
    renderNotes();
    closeNoteSheet();
  } catch (err) { toast(`Couldn’t save the note: ${err.message}`, 4000); }
  finally { busy(btn, false); }
});

$('note-delete').addEventListener('click', async () => {
  const n = noteTarget && noteTarget.note;
  if (!n) return;
  try {
    await api.deleteNote(n.id);
    view.notes = view.notes.filter(x => x.id !== n.id);
    renderNotes();
    closeNoteSheet();
  } catch (err) { toast(err.message, 4000); }
});

// ---------------------------------------------------------------------------
// Live updates from friends

let boardReloadTimer;
function onLiveChange(table, type, row, old) {
  if (table === 'photos') {
    clearTimeout(boardReloadTimer);
    boardReloadTimer = setTimeout(loadBoard, 600);
    return;
  }
  const photo = view.photo;
  if (table === 'notes') {
    if (!photo) { clearTimeout(boardReloadTimer); boardReloadTimer = setTimeout(loadBoard, 1500); return; }
    if (type === 'DELETE') view.notes = view.notes.filter(n => n.id !== old.id);
    else if (row.photo_id === photo.id) {
      const i = view.notes.findIndex(n => n.id === row.id);
      if (i >= 0) Object.assign(view.notes[i], row); else view.notes.push(row);
    } else return;
    if ($('note-sheet').hidden) renderNotes();
  } else if (table === 'strokes' && photo) {
    if (type === 'DELETE') view.strokes = view.strokes.filter(s => s.id !== old.id);
    else if (row.photo_id === photo.id && !view.strokes.some(s => s.id === row.id)) {
      // our own new line may still be waiting for its id; don't draw it twice
      const pendingMine = view.strokes.find(s => !s.id && s.author_id === row.author_id
        && JSON.stringify(s.points) === JSON.stringify(row.points));
      if (pendingMine) pendingMine.id = row.id; else view.strokes.push(row);
    } else return;
    drawInk(); updateUndo();
  }
}

// ---------------------------------------------------------------------------
boot();
