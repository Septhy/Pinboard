// Data layer. Talks to Supabase when configured, otherwise runs a local demo
// that keeps everything in this browser only.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const SIGNED_URL_SECONDS = 60 * 60 * 6;

// Read the invite / password-reset marker before supabase-js clears the URL.
const urlHash = new URLSearchParams(location.hash.slice(1));
const arrivedToSetPassword = ['invite', 'recovery'].includes(urlHash.get('type'));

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
  return { id: u.id, email: u.email || '', name: (u.user_metadata && u.user_metadata.name) || '' };
}

class SupabaseBackend {
  constructor(client) {
    this.mode = 'supabase';
    this.sb = client;
    this.needsPassword = arrivedToSetPassword;
    this._user = null;
  }

  async init() {
    const { data } = await this.sb.auth.getSession();
    this._user = cleanUser(data.session && data.session.user);
    return this._user;
  }

  onAuthChange(cb) {
    this.sb.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') this.needsPassword = true;
      this._user = cleanUser(session && session.user);
      cb(this._user, event);
    });
  }

  user() { return this._user; }

  async signIn(email, password) {
    const { data, error } = await this.sb.auth.signInWithPassword({ email, password });
    if (error) throw new Error(error.message === 'Invalid login credentials'
      ? 'That email and password don’t match.' : error.message);
    this._user = cleanUser(data.user);
    return this._user;
  }

  async sendReset(email) {
    const { error } = await this.sb.auth.resetPasswordForEmail(email, {
      redirectTo: location.origin + location.pathname,
    });
    if (error) throw new Error(error.message);
  }

  async setPassword(password) {
    const { data, error } = await this.sb.auth.updateUser({ password });
    if (error) throw new Error(error.message);
    this.needsPassword = false;
    this._user = cleanUser(data.user);
  }

  async setName(name) {
    const { data, error } = await this.sb.auth.updateUser({ data: { name } });
    if (error) throw new Error(error.message);
    this._user = cleanUser(data.user);
  }

  async signOut() { await this.sb.auth.signOut(); this._user = null; }

  async listPhotos() {
    const { data, error } = await this.sb.from('photos')
      .select('*, notes(count)').order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    if (!data.length) return [];
    const { data: urls, error: urlErr } = await this.sb.storage.from('photos')
      .createSignedUrls(data.map(p => p.path), SIGNED_URL_SECONDS);
    if (urlErr) throw new Error(urlErr.message);
    const byPath = new Map(urls.map(u => [u.path, u.signedUrl]));
    return data.map(p => ({
      ...p,
      url: byPath.get(p.path) || '',
      noteCount: (p.notes && p.notes[0] && p.notes[0].count) || 0,
    }));
  }

  async uploadPhoto(blob, { caption, width, height }) {
    const u = this._user;
    const path = `${u.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
    const up = await this.sb.storage.from('photos').upload(path, blob, { contentType: 'image/jpeg' });
    if (up.error) throw new Error(up.error.message);
    const { error } = await this.sb.from('photos')
      .insert({ path, caption, width, height, author_name: u.name });
    if (error) {
      await this.sb.storage.from('photos').remove([path]);
      throw new Error(error.message);
    }
  }

  async deletePhoto(photo) {
    const { error } = await this.sb.from('photos').delete().eq('id', photo.id);
    if (error) throw new Error(error.message);
    await this.sb.storage.from('photos').remove([photo.path]);
  }

  async loadDetail(photoId) {
    const [n, s] = await Promise.all([
      this.sb.from('notes').select('*').eq('photo_id', photoId).order('created_at'),
      this.sb.from('strokes').select('*').eq('photo_id', photoId).order('created_at'),
    ]);
    if (n.error) throw new Error(n.error.message);
    if (s.error) throw new Error(s.error.message);
    return { notes: n.data, strokes: s.data };
  }

  async addNote(note) {
    const { data, error } = await this.sb.from('notes')
      .insert({ ...note, author_name: this._user.name }).select().single();
    if (error) throw new Error(error.message);
    return data;
  }

  async updateNote(id, fields) {
    const { error } = await this.sb.from('notes').update(fields).eq('id', id);
    if (error) throw new Error(error.message);
  }

  async deleteNote(id) {
    const { error } = await this.sb.from('notes').delete().eq('id', id);
    if (error) throw new Error(error.message);
  }

  async addStroke(stroke) {
    const { data, error } = await this.sb.from('strokes').insert(stroke).select().single();
    if (error) throw new Error(error.message);
    return data;
  }

  async deleteStroke(id) {
    const { error } = await this.sb.from('strokes').delete().eq('id', id);
    if (error) throw new Error(error.message);
  }

  // handlers: { change(table, eventType, newRow, oldRow) }
  subscribe(onChange) {
    const ch = this.sb.channel('board');
    for (const table of ['photos', 'notes', 'strokes']) {
      ch.on('postgres_changes', { event: '*', schema: 'public', table },
        p => onChange(table, p.eventType, p.new, p.old));
    }
    ch.subscribe();
    return () => this.sb.removeChannel(ch);
  }
}

// ---------------------------------------------------------------------------
// Demo mode: one pretend member, everything saved in localStorage.
const DEMO_KEY = 'pinboard-demo-v1';

class DemoBackend {
  constructor() {
    this.mode = 'demo';
    this.needsPassword = false;
    this.db = { photos: [], notes: [], strokes: [], user: null };
    try {
      const saved = JSON.parse(localStorage.getItem(DEMO_KEY) || 'null');
      if (saved) this.db = { ...this.db, ...saved };
    } catch { /* storage unavailable: start empty */ }
  }

  _save() {
    try { localStorage.setItem(DEMO_KEY, JSON.stringify(this.db)); }
    catch { throw new Error('This browser is out of demo storage space. Delete a photo, or set up Supabase.'); }
  }

  _id() { return (crypto.randomUUID && crypto.randomUUID()) || String(Date.now() + Math.random()); }

  async init() { return this.db.user; }
  onAuthChange() {}
  user() { return this.db.user; }

  async signIn(email) {
    this.db.user = { id: 'demo-user', email: email || 'demo@example.com', name: '' };
    this._save();
    return this.db.user;
  }
  async sendReset() {}
  async setPassword() { this.needsPassword = false; }
  async setName(name) { this.db.user.name = name; this._save(); }
  async signOut() { this.db.user = null; this._save(); }

  async listPhotos() {
    return [...this.db.photos].reverse().map(p => ({
      ...p, noteCount: this.db.notes.filter(n => n.photo_id === p.id).length,
    }));
  }

  async uploadPhoto(blob, { caption, width, height }) {
    const url = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(new Error('Could not read the picture.'));
      r.readAsDataURL(blob);
    });
    const prev = this.db.photos;
    this.db.photos = [...prev, {
      id: this._id(), path: '', url, caption, width, height,
      author_id: this.db.user.id, author_name: this.db.user.name,
      created_at: new Date().toISOString(),
    }];
    try { this._save(); } catch (e) { this.db.photos = prev; throw e; }
  }

  async deletePhoto(photo) {
    this.db.photos = this.db.photos.filter(p => p.id !== photo.id);
    this.db.notes = this.db.notes.filter(n => n.photo_id !== photo.id);
    this.db.strokes = this.db.strokes.filter(s => s.photo_id !== photo.id);
    this._save();
  }

  async loadDetail(photoId) {
    return {
      notes: this.db.notes.filter(n => n.photo_id === photoId),
      strokes: this.db.strokes.filter(s => s.photo_id === photoId),
    };
  }

  async addNote(note) {
    const row = { ...note, id: this._id(), author_id: this.db.user.id,
      author_name: this.db.user.name, created_at: new Date().toISOString() };
    this.db.notes.push(row); this._save(); return row;
  }
  async updateNote(id, fields) {
    const n = this.db.notes.find(x => x.id === id);
    if (n) Object.assign(n, fields);
    this._save();
  }
  async deleteNote(id) { this.db.notes = this.db.notes.filter(n => n.id !== id); this._save(); }

  async addStroke(stroke) {
    const row = { ...stroke, id: this._id(), author_id: this.db.user.id, created_at: new Date().toISOString() };
    this.db.strokes.push(row); this._save(); return row;
  }
  async deleteStroke(id) { this.db.strokes = this.db.strokes.filter(s => s.id !== id); this._save(); }

  subscribe() { return () => {}; }
}
