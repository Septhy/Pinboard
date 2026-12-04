// Data layer. Talks to Supabase when configured, otherwise runs a local demo
// that keeps everything in this browser only.
import { SUPABASE_URL, SUPABASE_ANON_KEY, GROUP_EMAIL, PASSWORD_PREFIX } from './config.js?v=20261204-131649';

// Links to the private files stop working after an hour; the board renews
// them while it is open, so a copied link soon goes dead.
const SIGNED_URL_SECONDS = 60 * 60;

// Each phone keeps its own display name; everyone shares one group login.
const NAME_KEY = 'pinboard-name';
function localName() { try { return localStorage.getItem(NAME_KEY) || ''; } catch { return ''; } }
function saveLocalName(name) { try { localStorage.setItem(NAME_KEY, name); } catch { /* fine */ } }

export async function createBackend() {
  if (SUPABASE_URL && SUPABASE_ANON_KEY) {
    const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm');
    return new SupabaseBackend(createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    }));
  }
  return new DemoBackend();
}

function cleanUser(u) {
  if (!u) return null;
  return { id: u.id, name: localName() };
}

function fail(error) {
  if (!error) return;
  if (/schema cache|does not exist/i.test(error.message)) {
    throw new Error('This needs the latest supabase/schema.sql. Run it once in the Supabase SQL Editor.');
  }
  throw new Error(error.message);
}

// Insert a row; if the board's database predates dates (no taken_at column
// yet), try again without the date so posting still works.
async function insertRow(sb, table, row) {
  let res = await sb.from(table).insert(row).select().single();
  if (res.error && 'taken_at' in row && /taken_at/.test(res.error.message)) {
    const { taken_at, ...rest } = row;
    res = await sb.from(table).insert(rest).select().single();
  }
  return res;
}

class SupabaseBackend {
  constructor(client) {
    this.mode = 'supabase';
    this.sb = client;
    this._user = null;
  }

  async init() {
    const { data } = await this.sb.auth.getSession();
    this._user = cleanUser(data.session && data.session.user);
    return this._user;
  }

  onAuthChange(cb) {
    this.sb.auth.onAuthStateChange((event, session) => {
      this._user = cleanUser(session && session.user);
      cb(this._user, event);
    });
  }

  user() { return this._user; }

  async signIn(code) {
    const { data, error } = await this.sb.auth.signInWithPassword({
      email: GROUP_EMAIL, password: PASSWORD_PREFIX + code,
    });
    if (error) {
      if (/invalid login/i.test(error.message)) throw new Error('That\u2019s not the right password.');
      if (/rate|too many/i.test(error.message)) throw new Error('Too many tries. Wait a few minutes and try again.');
      throw new Error(error.message);
    }
    this._user = cleanUser(data.user);
    return this._user;
  }

  async setName(name) { saveLocalName(name); if (this._user) this._user.name = name; }

  async signOut() { await this.sb.auth.signOut(); this._user = null; }

  async signUrls(photos) {
    const paths = photos.flatMap(p => [p.path, p.poster_path]).filter(Boolean);
    if (!paths.length) return photos;
    const { data, error } = await this.sb.storage.from('photos').createSignedUrls(paths, SIGNED_URL_SECONDS);
    fail(error);
    const byPath = new Map(data.map(u => [u.path, u.signedUrl]));
    return photos.map(p => ({
      ...p, url: byPath.get(p.path) || '', poster_url: (p.poster_path && byPath.get(p.poster_path)) || '',
    }));
  }

  async renewUrls(photos) { return this.signUrls(photos); }

  // Everything on the board in one go.
  async loadBoard() {
    const [p, n, s, c] = await Promise.all([
      this.sb.from('photos').select('*').order('z'),
      this.sb.from('notes').select('*').order('created_at'),
      this.sb.from('strokes').select('*').order('created_at'),
      this.sb.from('comments').select('*').order('created_at'),
    ]);
    fail(p.error); fail(n.error); fail(s.error);
    // A board set up before comments existed still loads, just without them.
    const comments = c.error ? [] : c.data;
    return { photos: await this.signUrls(p.data), notes: n.data, strokes: s.data, comments };
  }

  async getPhoto(id) {
    const { data, error } = await this.sb.from('photos').select('*').eq('id', id).maybeSingle();
    fail(error);
    return data ? (await this.signUrls([data]))[0] : null;
  }

  // media: { blob, contentType, ext, kind, poster (jpeg blob or null) }
  async uploadPhoto(media, fields) {
    const u = this._user;
    const base = `${u.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const path = `${base}.${media.ext}`;
    const up = await this.sb.storage.from('photos').upload(path, media.blob, { contentType: media.contentType });
    fail(up.error);
    let poster_path = null;
    if (media.poster) {
      const pp = await this.sb.storage.from('photos').upload(`${base}-poster.jpg`, media.poster, { contentType: 'image/jpeg' });
      if (!pp.error) poster_path = `${base}-poster.jpg`;
    }
    const { data, error } = await insertRow(this.sb, 'photos',
      { ...fields, kind: media.kind, path, poster_path, author_name: u.name, z: Date.now() });
    if (error) {
      await this.sb.storage.from('photos').remove([path, poster_path].filter(Boolean));
      throw new Error(error.message);
    }
    return (await this.signUrls([data]))[0];
  }

  async updatePhoto(id, fields) {
    const { error } = await this.sb.from('photos').update(fields).eq('id', id);
    fail(error);
  }

  // A still picture for a clip that was posted without one.
  async savePoster(photo, blob) {
    const path = `${this._user.id}/poster-${photo.id}-${Date.now()}.jpg`;
    const up = await this.sb.storage.from('photos').upload(path, blob, { contentType: 'image/jpeg' });
    fail(up.error);
    const { error } = await this.sb.from('photos').update({ poster_path: path }).eq('id', photo.id);
    if (error) { await this.sb.storage.from('photos').remove([path]); fail(error); }
    const [signed] = await this.signUrls([{ ...photo, poster_path: path }]);
    return { poster_path: path, poster_url: signed.poster_url };
  }

  async deletePhoto(photo) {
    const { error } = await this.sb.from('photos').delete().eq('id', photo.id);
    fail(error);
    await this.sb.storage.from('photos').remove([photo.path, photo.poster_path].filter(Boolean));
  }

  async addNote(note) {
    const { data, error } = await insertRow(this.sb, 'notes', { ...note, author_name: this._user.name });
    fail(error);
    return data;
  }

  async updateNote(id, fields) {
    const { error } = await this.sb.from('notes').update(fields).eq('id', id);
    fail(error);
  }

  async deleteNote(id) {
    const { error } = await this.sb.from('notes').delete().eq('id', id);
    fail(error);
  }

  async addStroke(stroke) {
    const { data, error } = await insertRow(this.sb, 'strokes', { ...stroke, author_name: this._user.name });
    fail(error);
    return data;
  }

  async updateStroke(id, fields) {
    const { error } = await this.sb.from('strokes').update(fields).eq('id', id);
    fail(error);
  }

  async deleteStroke(id) {
    const { error } = await this.sb.from('strokes').delete().eq('id', id);
    fail(error);
  }

  async getTitle() {
    const { data, error } = await this.sb.from('board_settings').select('title').eq('id', 1).maybeSingle();
    return error || !data ? null : data.title;   // older boards without the table keep the default name
  }

  async setTitle(title) {
    const { error } = await this.sb.from('board_settings')
      .update({ title, updated_by: this._user.name, updated_at: new Date().toISOString() }).eq('id', 1)
      .select('id').single();
    if (error && /(board_settings|0 rows|JSON object)/.test(error.message)) {
      throw new Error('Renaming needs the latest supabase/schema.sql. Run it once in the Supabase SQL Editor.');
    }
    fail(error);
  }

  async addComment(photoId, body) {
    const { data, error } = await this.sb.from('comments')
      .insert({ photo_id: photoId, body, author_name: this._user.name }).select().single();
    if (error && /comments/.test(error.message) && /(does not exist|schema cache)/.test(error.message)) {
      throw new Error('Comments need the latest supabase/schema.sql. Run it once in the Supabase SQL Editor.');
    }
    fail(error);
    return data;
  }

  async deleteComment(id) {
    const { error } = await this.sb.from('comments').delete().eq('id', id);
    fail(error);
  }

  // onChange(table, eventType, newRow, oldRow): saved changes from the database.
  // onLive(message): quick position updates while someone is dragging.
  subscribe(onChange, onLive) {
    const db = this.sb.channel('board-db');
    for (const table of ['photos', 'notes', 'strokes', 'comments', 'board_settings']) {
      db.on('postgres_changes', { event: '*', schema: 'public', table },
        p => onChange(table, p.eventType, p.new, p.old));
    }
    db.subscribe();
    const live = this.sb.channel('board-live', { config: { broadcast: { self: false, ack: false } } });
    live.on('broadcast', { event: 'move' }, ({ payload }) => onLive(payload));
    live.subscribe();
    this._live = live;
    return () => { this.sb.removeChannel(db); this.sb.removeChannel(live); this._live = null; };
  }

  sendLive(message) {
    if (this._live) this._live.send({ type: 'broadcast', event: 'move', payload: message });
  }
}

// ---------------------------------------------------------------------------
// Demo mode: one pretend member, everything saved in localStorage. Tabs of the
// same browser see each other's changes live, which is handy for trying it out.
const DEMO_KEY = 'pinboard-demo-v2';

class DemoBackend {
  constructor() {
    this.mode = 'demo';
    this.db = { photos: [], notes: [], strokes: [], comments: [], user: null };
    try {
      const saved = JSON.parse(localStorage.getItem(DEMO_KEY) || 'null');
      if (saved) this.db = { ...this.db, ...saved };
    } catch { /* storage unavailable: start empty */ }
  }

  _save() {
    try { localStorage.setItem(DEMO_KEY, JSON.stringify(this.db)); }
    catch { throw new Error('This browser is out of demo storage space. Delete a picture, or set up Supabase.'); }
  }

  _reload() {
    try {
      const saved = JSON.parse(localStorage.getItem(DEMO_KEY) || 'null');
      if (saved) this.db = { ...saved, user: this.db.user };
    } catch { /* keep what we have */ }
  }

  _emit(table, eventType, row, old) {
    if (this._bc) this._bc.postMessage({ type: 'change', table, eventType, row, old });
  }

  _id() { return (crypto.randomUUID && crypto.randomUUID()) || String(Date.now() + Math.random()); }
  _now() { return new Date().toISOString(); }

  onAuthChange() {}
  user() { return this.db.user; }

  async init() { if (this.db.user) this.db.user.name = localName(); return this.db.user; }
  async signIn() {
    this.db.user = { id: 'demo-user', name: localName() };
    this._save();
    return this.db.user;
  }
  async setName(name) { saveLocalName(name); this.db.user.name = name; }
  async signOut() { this.db.user = null; this._save(); }

  async loadBoard() {
    const clone = a => a.map(x => ({ ...x }));
    return {
      photos: clone(this.db.photos).sort((a, b) => a.z - b.z),
      notes: clone(this.db.notes),
      strokes: clone(this.db.strokes),
      comments: clone(this.db.comments || []),
    };
  }

  async renewUrls(photos) { return photos; }
  async getPhoto(id) { const p = this.db.photos.find(x => x.id === id); return p ? { ...p } : null; }

  async uploadPhoto(media, fields) {
    if (media.kind === 'video' && media.blob.size > 3 * 1024 * 1024) {
      throw new Error('The demo can only keep clips under 3 MB in this browser. Set up Supabase for real videos.');
    }
    const asDataUrl = blob => new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(new Error('Could not read that file.'));
      r.readAsDataURL(blob);
    });
    const url = await asDataUrl(media.blob);
    const poster_url = media.poster ? await asDataUrl(media.poster) : '';
    const row = {
      ...fields, kind: media.kind, id: this._id(), path: '', poster_path: null, url, poster_url, z: Date.now(),
      author_id: this.db.user.id, author_name: this.db.user.name, created_at: this._now(),
    };
    this.db.photos.push(row);
    try { this._save(); } catch (e) { this.db.photos.pop(); throw e; }
    this._emit('photos', 'INSERT', { id: row.id }, null);
    return { ...row };
  }

  async savePoster(photo, blob) {
    const poster_url = await new Promise((res, rej) => {
      const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob);
    });
    const p = this.db.photos.find(x => x.id === photo.id);
    if (p) { p.poster_url = poster_url; this._save(); }
    return { poster_path: null, poster_url };
  }

  async updatePhoto(id, fields) {
    const p = this.db.photos.find(x => x.id === id);
    if (p) Object.assign(p, fields);
    this._save();
    if (p) this._emit('photos', 'UPDATE', { ...p, url: undefined, poster_url: undefined }, null);
  }

  async deletePhoto(photo) {
    this.db.photos = this.db.photos.filter(p => p.id !== photo.id);
    this.db.notes = this.db.notes.filter(n => n.photo_id !== photo.id);
    this.db.strokes = this.db.strokes.filter(s => s.photo_id !== photo.id);
    this.db.comments = (this.db.comments || []).filter(c => c.photo_id !== photo.id);
    this._save();
    this._emit('photos', 'DELETE', null, { id: photo.id });
  }

  async addNote(note) {
    const row = { photo_id: null, ...note, id: this._id(), author_id: this.db.user.id,
      author_name: this.db.user.name, created_at: this._now() };
    this.db.notes.push(row); this._save(); this._emit('notes', 'INSERT', row, null); return { ...row };
  }
  async updateNote(id, fields) {
    const n = this.db.notes.find(x => x.id === id);
    if (n) Object.assign(n, fields);
    this._save();
    if (n) this._emit('notes', 'UPDATE', n, null);
  }
  async deleteNote(id) { this.db.notes = this.db.notes.filter(n => n.id !== id); this._save(); this._emit('notes', 'DELETE', null, { id }); }

  async addStroke(stroke) {
    const row = { photo_id: null, ...stroke, id: this._id(), author_id: this.db.user.id,
      author_name: this.db.user.name, created_at: this._now() };
    this.db.strokes.push(row); this._save(); this._emit('strokes', 'INSERT', row, null); return { ...row };
  }
  async updateStroke(id, fields) {
    const st = this.db.strokes.find(x => x.id === id);
    if (st) Object.assign(st, fields);
    this._save();
    if (st) this._emit('strokes', 'UPDATE', st, null);
  }
  async deleteStroke(id) { this.db.strokes = this.db.strokes.filter(s => s.id !== id); this._save(); this._emit('strokes', 'DELETE', null, { id }); }

  async getTitle() { return this.db.title || null; }
  async setTitle(title) {
    this.db.title = title; this._save();
    this._emit('board_settings', 'UPDATE', { id: 1, title, updated_by: this.db.user.name }, null);
  }

  async addComment(photoId, body) {
    const row = { id: this._id(), photo_id: photoId, body, author_id: this.db.user.id,
      author_name: this.db.user.name, created_at: this._now() };
    (this.db.comments = this.db.comments || []).push(row);
    this._save(); this._emit('comments', 'INSERT', row, null);
    return { ...row };
  }
  async deleteComment(id) {
    this.db.comments = (this.db.comments || []).filter(c => c.id !== id);
    this._save(); this._emit('comments', 'DELETE', null, { id });
  }

  subscribe(onChange, onLive) {
    if (typeof BroadcastChannel === 'undefined') return () => {};
    const bc = new BroadcastChannel('pinboard-demo');
    bc.onmessage = ({ data }) => {
      if (data.type === 'live') onLive(data.payload);
      else if (data.type === 'change') { this._reload(); onChange(data.table, data.eventType, data.row, data.old); }
    };
    this._bc = bc;
    return () => { bc.close(); this._bc = null; };
  }

  sendLive(message) { if (this._bc) this._bc.postMessage({ type: 'live', payload: message }); }
}
