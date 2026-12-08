import { HttpError } from './http-error.mjs';
import {genreLabel} from '../../src/holy-genres.js';
import { tasteKey, prefKey, publicTasteURL, cleanTasteMeta, cleanLanguages, mergeLibraryState, normalizeTaste, cleanForeign } from './taste-state.mjs';
import { readFileSync, mkdirSync, writeFileSync, renameSync, copyFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { TasteModel } from './taste-model.mjs';

// What the owner watched, where they stopped, what they told Holy they like, and
// what that says about their taste. Series (anime, doramas, shows) are kept per
// show, so «Continuar viendo» shows one card per show. Stored locally; portable tastes merge when the desktop devices hand over.
const MAX_ENTRIES = 300;
const MAX_VOTES = 500;
const DAY = 86400000;
export const FINISHED = (t, duration) => duration > 0 && (t >= duration * 0.92 || duration - t < 90);

export const entryKey = item => item.show || item.url;
// Same film or show on two sites: compare titles without accents, case or punctuation.
export const titleKey = item => String(item?.title || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + '|' + (item?.kind === 'movie' ? 'movie' : 'show');
const number = value => (Number.isFinite(Number(value)) ? Number(value) : 0);
const strings = value => (Array.isArray(value) ? value.filter(entry => typeof entry === 'string' && entry).slice(0, 12) : []);
const record = value => value && typeof value === 'object' && !Array.isArray(value);

// Next episode by each site's own address pattern; null when unknown.
export function nextEpisode(entry) {
  const url = entry.url || '';
  let match;
  if ((match = /^(https:\/\/jkanime\.net\/[^/]+\/)(\d+)\/$/.exec(url))) return { url: match[1] + (Number(match[2]) + 1) + '/', label: 'Episodio ' + (Number(match[2]) + 1), episode: Number(match[2]) + 1 };
  if ((match = /^(https:\/\/[^/]+\/cap\/.+-capitulo-)(\d+)\/$/.exec(url))) return { url: match[1] + (Number(match[2]) + 1) + '/', label: 'Capitulo ' + (Number(match[2]) + 1), episode: Number(match[2]) + 1 };
  if ((match = /^(.+\/episodio-)(\d+)x(\d+)$/.exec(url))) return { url: `${match[1]}${match[2]}x${Number(match[3]) + 1}`, label: `Episodio ${match[2]}x${Number(match[3]) + 1}` };
  if ((match = /^(https:\/\/[^/]+\/capitulos\/[\w-]+-)(\d+)x(\d+)$/.exec(url))) return { url: `${match[1]}${match[2]}x${Number(match[3]) + 1}`, label: `T${match[2]} · Capítulo ${Number(match[3]) + 1}`, episode: Number(match[3]) + 1 };
  return null;
}

// The shape every stored title keeps, whatever arrives (old files, odd site data).
function cleanEntry(entry) {
  if (!record(entry) || typeof entry.key !== 'string' || typeof entry.url !== 'string' || !/^https:\/\//.test(entry.url)) return null;
  return { ...entry, title: String(entry.title || ''), genres: strings(entry.genres), studios: strings(entry.studios), t: number(entry.t), duration: number(entry.duration), plays: Math.max(1, number(entry.plays)),
    watched: number(entry.watched), updatedAt: number(entry.updatedAt) || 0, finished: entry.finished === true };
}
// Queue is local to this computer; keep catalogue fields, never player URLs or progress.
function cleanQueued(item) {
  if (!record(item) || !publicTasteURL(item.url) || !item.source || !item.title || item.chip || item.discover) return null;
  const out = {};
  for (const key of ['url','show','source','title','kind','poster','backdrop','subtitle','language']) {
    if (typeof item[key] === 'string') out[key] = (['url','show','poster','backdrop'].includes(key) ? publicTasteURL(item[key]) : item[key]).slice(0, 2048);
  }
  out.isShow = item.isShow === true;
  out.genres = strings(item.genres);
  if (typeof item.year === 'string') out.year = item.year.slice(0, 10);
  for (const key of ['year','episode']) if (Number.isFinite(item[key])) out[key] = item[key];
  return out;
}
// Ratings: 2 «Me encanta», 1 «Me gusta», −1 «No es para mí».
export const RATINGS = [2, 1, -1];
const RATING_WEIGHT = { 2: 2.5, 1: 1.5, '-1': -1.5 };
function cleanVote(vote) {
  if (!record(vote) || !publicTasteURL(vote.url || vote.key) || typeof vote.key !== 'string' || !RATINGS.includes(vote.vote)) return null;
  return { key: publicTasteURL(vote.show || vote.url || vote.key), url: publicTasteURL(vote.url || ''), title: String(vote.title || ''), kind: String(vote.kind || ''), source: String(vote.source || ''), show: publicTasteURL(vote.show || ''),
    genres: strings(vote.genres), studios: strings(vote.studios), country: String(vote.country || ''), poster: publicTasteURL(vote.poster || ''), backdrop: publicTasteURL(vote.backdrop || ''),
    year: String(vote.year || ''), vote: vote.vote, at: number(vote.at) };
}
// Explicit tastes chosen in «Gustos»: a genre, a producer/studio, a country or a person (actor or
// director), liked (1) or not (−1).
export const PREF_TYPES = ['genre', 'studio', 'country', 'person'];
// The saga a title belongs to: its main title, before «:» or « - » («One Piece» for «One Piece:
// Heroínas»). `sequel` when the title goes on after it: two bare titles alike are remakes, not a saga.
export function sagaOf(item) {
  const title = String(item?.title || '');
  const name = normalizeTaste(title.split(/\s*:\s*|\s+[-–—]\s+|\s*\(/)[0]);
  return name.replace(/\s+/g, '').length >= 4 ? { key: name, sequel: /:|\s[-–—]\s/.test(title) } : null;
}
// How much two titles have in common (0…1): rarer shared genres count more, a shared saga or
// person a lot, the same kind a little. Used for variety and for «Porque viste…».
export function likeness(a, b, { people = () => [], rarity = null } = {}) {
  const weight = name => rarity?.get(name) ?? 1;
  const [x, y] = [a, b].map(item => new Set(strings(item?.genres).map(genreLabel)));
  const union = [...new Set([...x, ...y])];
  const genres = union.length ? union.filter(name => x.has(name) && y.has(name)).reduce((sum, name) => sum + weight(name), 0) / union.reduce((sum, name) => sum + weight(name), 0) : 0;
  const [sa, sb] = [sagaOf(a), sagaOf(b)];
  const saga = sa && sb && sa.key === sb.key && (sa.sequel || sb.sequel || a.kind !== b.kind) ? 1 : 0;
  const names = new Set(people(a).map(person => person.name));
  const shared = people(b).filter(person => names.has(person.name)).length;
  return Math.min(1, 0.55 * genres + 0.5 * saga + 0.25 * Math.min(2, shared) + (a.kind === b.kind ? 0.1 : 0));
}
// «dragon ball» for «Dragon Ball Z: Plan…» and «Dragon Ball Movie 3»: a looser saga, for the ranking's variety.
export const franchiseOf = item => normalizeTaste(String(item?.title || '').split(/\s*:\s*|\s+[-–—]\s+|\s*\(/)[0]).split(' ').filter(word => word.length > 1).slice(0, 2).join(' ') || titleKey(item);
const saturate = value => (value >= 0 ? 1 : -1) * (1 - Math.exp(-Math.abs(value) / 1.5));
const BILLING = [1, 0.7, 0.5];
const billing = person => (person.role === 'director' ? 0.8 : BILLING[person.order] ?? 0.4);
const cleanPref = pref => (record(pref) && PREF_TYPES.includes(pref.type) && typeof pref.name === 'string' && pref.name.trim() && [1, -1].includes(pref.value)
  ? { type: pref.type, name: pref.name.trim().slice(0, 60), value: pref.value, at: number(pref.at) } : null);

export class Library {
  constructor(file = '.local/holy-library.json', now = () => Date.now()) {
    this.file = file; this.now = now; this.version = 1;
    let data = {};
    if (existsSync(file)) {
      try {
        data = JSON.parse(readFileSync(file, 'utf8'));
        if (!record(data)) throw Error('shape');
      }
      catch {
        data = {};
        // A damaged file is kept aside, never silently overwritten.
        try { copyFileSync(file, `${file}.dañado-${Date.now()}`); } catch { /* Nothing to keep. */ }
      }
    }
    this.entries = (Array.isArray(data.entries) ? data.entries : []).map(cleanEntry).filter(Boolean);
    this.votes = (Array.isArray(data.votes) ? data.votes : []).map(cleanVote).filter(Boolean);
    this.prefs = (Array.isArray(data.prefs) ? data.prefs : []).map(cleanPref).filter(Boolean);
    this.tasteMeta = cleanTasteMeta(data.tasteMeta);
    // The language chosen for each series («Between Steps» in Latino, in Korean…), by show key.
    this.languages = cleanLanguages(data.languages);
    this.watchQueue = (Array.isArray(data.watchQueue) ? data.watchQueue : []).map(cleanQueued).filter(Boolean).slice(0, 100);
    // Fields a newer Holy added (kept untouched for it; see cleanForeign).
    this.foreign = cleanForeign(data.foreign); this.foreignMeta = cleanForeign(data.foreignMeta);
    this.progressSamples = new Map();
    this.asked = data.asked && typeof data.asked === 'object' && !Array.isArray(data.asked) ? Object.fromEntries(Object.entries(data.asked).filter(([, at]) => Number.isFinite(at))) : {};
    // The learned model (taste-model.mjs) for the owner's real library; tests and tools opt in with useModel.
    this.model = file === '.local/holy-library.json' ? new TasteModel({ now }) : null;
  }
  useModel(model) { this.model = model || null; return this; }
  // What the model needs to read a title: its people, awards, saga, and what the catalogue knows of
  // it when the saved copy lacks genres, year or country (titles opened from a search).
  modelContext() {
    const version = this.version + ':' + this.rarityVersion + ':' + this.factsVersion;
    if (this.contextCache?.version === version) return this.contextCache.context;
    const sagas = new Map(), shared = new Map();
    for (const item of [...this.entries, ...this.votes]) { const saga = sagaOf(item); if (saga && !sagas.has(saga.key)) sagas.set(saga.key, item.title); }
    // A saga counts only when two different titles share it (One Piece and One Piece: Heroínas);
    // alone it just names one title and the model would memorise it instead of learning.
    for (const item of [...this.entries, ...this.votes, ...(this.catalogue || [])]) {
      const saga = sagaOf(item);
      if (saga) { if (!shared.has(saga.key)) shared.set(saga.key, new Set()); shared.get(saga.key).add(titleKey(item)); }
    }
    const index = this.catalogueIndex || new Map();
    const saga = item => { const found = sagaOf(item); return found && shared.get(found.key)?.size >= 2 ? found : null; };
    const context = { people: item => this.peopleIn(item), acclaim: item => this.acclaimIn(item), saga, sagaTitle: key => sagas.get(key) || '',
      enrich: item => {
        const known = index.get(titleKey(item));
        if (!known) return item;
        const fill = {};
        for (const field of ['genres', 'studios']) if (!strings(item[field]).length && strings(known[field]).length) fill[field] = known[field];
        for (const field of ['year', 'country', 'rating', 'language']) if (!item[field] && known[field]) fill[field] = known[field];
        return Object.keys(fill).length ? { ...item, ...fill } : item;
      } };
    this.contextCache = { version, context };
    return context;
  }
  // The trained model once it has learned enough (≥ 3 liked titles and the catalogue); else null and
  // the hand-tuned affinity (`affinity` below) answers.
  learned() {
    if (!this.model || !this.catalogue?.length) return null;
    this.model.update({ entries: this.entries, votes: this.votes, prefs: this.prefs }, { catalogue: this.catalogue, context: this.modelContext(), key: this.version + ':' + this.rarityVersion + ':' + this.factsVersion });
    return this.model.ready ? this.model : null;
  }
  save() {
    this.version++;
    this.profileCache = null;
    this.entries.sort((a, b) => b.updatedAt - a.updatedAt).splice(MAX_ENTRIES);
    this.votes.sort((a, b) => b.at - a.at).splice(MAX_VOTES);
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = this.file + '.tmp';
    for (const key of Object.keys(this.asked).slice(0, -200)) delete this.asked[key];
    writeFileSync(temporary, JSON.stringify({ watchQueue: this.watchQueue, entries: this.entries, votes: this.votes, prefs: this.prefs, asked: this.asked, tasteMeta: this.tasteMeta, languages: this.languages,
      ...(Object.keys(this.foreign || {}).length ? { foreign: this.foreign } : {}), ...(Object.keys(this.foreignMeta || {}).length ? { foreignMeta: this.foreignMeta } : {}) }, null, 2) + '\n', { mode: 0o600 });
    renameSync(temporary, this.file);
  }
  tasteStamp() { this.tasteMeta.clock = Math.max(this.now(), this.tasteMeta.clock + 1, ...this.entries.map(e=>(e.updatedAt||0)+1), ...this.votes.map(v=>v.at+1), ...this.prefs.map(p=>p.at+1)); return this.tasteMeta.clock; }
  mergeTastes(snapshot) {
    if (!snapshot || snapshot.v !== 1 || !Array.isArray(snapshot.votes) || snapshot.votes.length > 500 || !Array.isArray(snapshot.prefs) || snapshot.prefs.length > 1000) throw Error('El archivo de gustos no es compatible.');
    const incoming = { votes: snapshot.votes.map(cleanVote).filter(Boolean), prefs: snapshot.prefs.map(cleanPref).filter(Boolean), tasteMeta: cleanTasteMeta(snapshot.tasteMeta) };
    const merged = mergeLibraryState(this, incoming);
    Object.assign(this, { votes: merged.votes, prefs: merged.prefs, tasteMeta: merged.tasteMeta }); this.save();
    return this.summary();
  }
  exportTastes() { return { v: 1, exportedAt: this.now(), votes: this.votes.map(cleanVote).filter(Boolean), prefs: this.prefs.map(cleanPref).filter(Boolean), tasteMeta: { ...this.tasteMeta, removedEntries: {}, removedLanguages: {} } }; }
  get(key) { return this.entries.find(entry => entry.key === key) || null; }
  // Seconds to resume from when this exact page was left unfinished.
  resumeAt(item) {
    const entry = this.get(entryKey(item));
    return entry && entry.url === item.url && !entry.finished && entry.t > 20 ? entry.t : 0;
  }
  start(item) {
    const key = entryKey(item);
    const previous = this.get(key);
    const sameEpisode = previous && previous.url === item.url;
    const entry = cleanEntry({
      ...(previous || {}), key, url: item.url, source: item.source, kind: item.kind, title: item.title, subtitle: item.subtitle || '',
      poster: item.poster || previous?.poster || '', backdrop: item.backdrop || previous?.backdrop || '', genres: item.genres?.length ? item.genres : previous?.genres || [],
      studios: item.studios?.length ? item.studios : previous?.studios || [], country: item.country || previous?.country || '', language: item.language || previous?.language || '',
      show: item.show || '', episode: item.episode || null, overview: item.overview || previous?.overview || '',
      year: item.year || previous?.year || '', rating: item.rating || previous?.rating || '',
      t: sameEpisode ? previous.t : 0, duration: sameEpisode ? previous.duration : 0, finished: sameEpisode ? previous.finished : false,
      plays: (previous?.plays || 0) + 1, watched: previous?.watched || 0, updatedAt: this.tasteStamp()
    });
    if (!entry) return null;
    this.progressSamples.set(key, { t: entry.t, d: entry.duration, at: this.now(), url: item.url });
    // Opened from the ranking: the titles shown above it were passed over (a weak «no»).
    if (!previous) this.model?.chose(item);
    this.entries = [entry, ...this.entries.filter(other => other.key !== key)];
    this.save();
    return entry;
  }
  progress(key, url, t, duration) {
    const entry = this.get(key);
    if (!entry || entry.url !== url || !(t >= 0) || !(duration > 0) || !Number.isFinite(t) || !Number.isFinite(duration)) return null;
    const previous = this.progressSamples.get(key);
    // An idle/paused device must not replace another device's newer position.
    if(previous?.url===url&&Math.round(previous.t)===Math.round(t)&&Math.round(previous.d)===Math.round(duration)){this.progressSamples.set(key,{...previous,at:this.now()});return entry;}
    const elapsed = previous ? Math.max(0, (this.now() - previous.at) / 1000) : 0;
    const advance = previous?.url === url ? t - previous.t : 0;
    const watched = advance > 0 && elapsed > 0 && advance <= elapsed + 2 ? Math.min(30, elapsed, advance) : 0;
    entry.watched = Math.max(entry.watched || 0, 0) + watched;
    this.progressSamples.set(key, { t, d: duration, at: this.now(), url });
    Object.assign(entry, { t: Math.round(t), duration: Math.round(duration), finished: FINISHED(t, duration), updatedAt: this.tasteStamp() });
    this.save();
    return entry;
  }
  // The remembered language of a title or series (null if never chosen).
  languageOf(item) { return this.languages[entryKey(item || {})] || null; }
  setLanguage(item, version) {
    const key = entryKey(item || {});
    if (!key) return null;
    const at=this.tasteStamp();
    if (!version) { this.tasteMeta.removedLanguages[key]=at; delete this.languages[key]; }
    else this.languages[key] = { id: String(version.id).slice(0, 40), kind: version.kind, label: String(version.label || '').slice(0, 80), at };
    this.languages=cleanLanguages(this.languages);
    this.save();
    return this.languages[key] || null;
  }
  remove(key) { this.tasteMeta.removedEntries[key] = this.tasteStamp(); this.progressSamples.delete(key); this.entries = this.entries.filter(entry => entry.key !== key); this.save(); }
  toggleQueue(item) {
    const clean = cleanQueued(item);
    if (!clean) throw new HttpError(400, 'invalid_queue_item', 'Ese título no se puede agregar a la cola.');
    const key = entryKey(clean);
    const exists = this.watchQueue.some(entry => entryKey(entry) === key);
    if (exists) this.watchQueue = this.watchQueue.filter(entry => entryKey(entry) !== key);
    else {
      if (this.watchQueue.length >= 100) throw new HttpError(409, 'queue_full', 'Tu cola está llena (100 títulos). Quita uno para agregar otro.');
      this.watchQueue.push(clean);
    }
    this.save();
    return !exists;
  }
  // Unfinished first; a finished episode becomes its next episode when the site's pattern allows it.
  continueWatching(limit = 20) {
    const list = [];
    for (const entry of [...this.entries].sort((a, b) => b.updatedAt - a.updatedAt)) {
      if (!entry.finished && entry.t > 20) list.push({ ...entry, resume: true, percent: entry.duration ? Math.min(99, Math.round(entry.t / entry.duration * 100)) : 0 });
      else if (entry.finished && entry.kind !== 'movie') {
        const next = nextEpisode(entry);
        if (next) list.push({ ...entry, url: next.url, subtitle: next.label, episode: next.episode || null, t: 0, percent: 0, upNext: true });
      }
      if (list.length >= limit) break;
    }
    return list;
  }

  // ---- Ratings: «Me encanta» (2), «Me gusta» (1), «No es para mí» (−1) or forget (0).
  vote(item, value) {
    const key = entryKey(item || {});
    if (!/^https:\/\//.test(String(key))) throw Error('Ese título no tiene una dirección válida.');
    const at = this.tasteStamp();
    const identity = tasteKey(this.votes.find(vote => vote.key === key) || item);
    this.tasteMeta.removedVotes[identity] = at;
    this.votes = this.votes.filter(vote => vote.key !== key && tasteKey(vote) !== identity);
    if (RATINGS.includes(value)) {
      const vote = cleanVote({ ...item, key, vote: value, at: at + 1 });
      if (vote) { this.tasteMeta.clock = vote.at; this.votes.unshift(vote); }
    }
    this.asked[key] = this.now();
    this.save();
    return this.voteOf(item);
  }
  voteOf(item) {
    let lookup = this.voteLookup;
    if (!lookup || lookup.version !== this.version || lookup.votes !== this.votes || lookup.length !== this.votes.length) {
      const byKey = new Map(), byTaste = new Map();
      this.votes.forEach((vote, index) => {
        if (!byKey.has(vote.key)) byKey.set(vote.key, index);
        const identity = tasteKey(vote);
        if (!byTaste.has(identity)) byTaste.set(identity, index);
      });
      lookup = this.voteLookup = { version: this.version, votes: this.votes, length: this.votes.length, byKey, byTaste };
    }
    // The original find accepted either address or title: preserve whichever
    // appears first, including when each identity matches a different vote.
    const address = lookup.byKey.get(entryKey(item || {}));
    const title = lookup.byTaste.get(tasteKey(item));
    const index = Math.min(address ?? Infinity, title ?? Infinity);
    return this.votes[index]?.vote || 0;
  }
  // Calibration resets ratings and chosen tastes; what was watched keeps counting.
  clearVotes() { this.tasteMeta.resetAt = this.tasteStamp(); this.votes = []; this.prefs = []; this.save(); }
  prefer(type, name, value) {
    if (!PREF_TYPES.includes(type) || !String(name || '').trim()) throw Error('Ese gusto no es válido.');
    const at = this.tasteStamp();
    this.tasteMeta.removedPrefs[prefKey({type, name})] = at;
    const pref = cleanPref({ type, name: String(name), value, at: at + 1 });
    this.prefs = this.prefs.filter(other => prefKey(other) !== prefKey({ type, name }));
    if (pref) { this.tasteMeta.clock = pref.at; this.prefs.unshift(pref); }
    this.save();
    return pref?.value || 0;
  }
  prefOf(type, name) { return this.prefs.find(pref => prefKey(pref) === prefKey({type, name}))?.value || 0; }
  // After watching a good while (finished, 60 %, or 15 min), ask once what the owner thought.
  pendingRating() {
    for (const entry of [...this.entries].sort((a, b) => b.updatedAt - a.updatedAt)) {
      if (this.now() - entry.updatedAt > 3 * DAY) break;
      const enough = (entry.watched || 0) >= 120 && (entry.finished || (entry.duration && entry.watched / entry.duration >= 0.6) || (entry.watched || 0) >= 900);
      if (enough && !this.voteOf(entry) && !this.asked[entry.key]) return { ...entry };
    }
    return null;
  }
  dismissRating(item) { this.asked[entryKey(item || {})] = this.now(); this.save(); }
  // Titles saved without genres (opened from a search or a page the catalogue never read) say
  // nothing about taste; `lookup(item)` finds them once (catalogue or the title's own page).
  async fillGenres(lookup, limit = 40) {
    this.genresTried ||= new Set();
    const missing = [...this.entries, ...this.votes].filter(item => !item.genres?.length && !this.genresTried.has(item.key)).slice(0, limit);
    let filled = 0;
    for (const item of missing) {
      this.genresTried.add(item.key);
      const genres = strings(await Promise.resolve().then(() => lookup(item)).catch(() => []));
      if (genres.length) { item.genres = genres; filled++; }
    }
    if (filled) this.save();
    return filled;
  }

  // How common each genre is in the catalogue (log of its rarity): watching «Drama», which is on a
  // third of all titles, says less about taste than watching «Música». Measured on the owner's own
  // history (`npm run holy:taste-eval`, 2026-11-03): with genres filled in, liked titles rose from 60th to 65th percentile.
  // `extra`: more titles the ranking may show (the lists' titles found on the sites); they join the
  // model's unlabeled sample, which must look like what it ranks, but not the genres' rarity.
  learnCatalogue(items, version, extra = []) {
    if (this.rarityVersion === version) return;
    const counts = new Map();
    const list = Array.isArray(items) ? items : [];
    // The catalogue as the model sees it: its unlabeled sample and the facts of saved titles.
    this.catalogue = [...list, ...(Array.isArray(extra) ? extra : [])].filter(item => item?.title);
    this.catalogueIndex = new Map();
    for (const item of this.catalogue) if (!this.catalogueIndex.has(titleKey(item)) || (!this.catalogueIndex.get(titleKey(item)).genres?.length && item.genres?.length)) this.catalogueIndex.set(titleKey(item), item);
    for (const item of list) for (const name of new Set(strings(item?.genres).map(genreLabel))) counts.set(name, (counts.get(name) || 0) + 1);
    const mean = counts.size ? [...counts.values()].reduce((sum, count) => sum + Math.log((list.length + 1) / (count + 1)), 0) / counts.size : 1;
    // Scaled so an average genre keeps weight 1.
    this.rarity = list.length ? new Map([...counts].map(([name, count]) => [name, Math.log((list.length + 1) / (count + 1)) / mean])) : null;
    this.rarityVersion = version; this.profileCache = null;
  }
  // Facts the catalogue knows about any title, watched or not: who is in it (`people(item)` →
  // [{ name, role, order }]) and how acclaimed it is (`acclaim(item)` → 0…1, from awards and critics'
  // lists); `base`: the share of acclaimed titles in the catalogue. A new version rebuilds the profile.
  learnFacts({ people = null, acclaim = null, base = 0 } = {}, version) {
    if (this.factsVersion === version) return;
    Object.assign(this, { peopleOf: people, acclaimOf: acclaim, acclaimBase: base, factsVersion: version, profileCache: null });
  }
  peopleIn(item) { try { return this.peopleOf?.(item) || []; } catch { return []; } }
  // Without the lists (tests, first start) a title the catalogue marked `acclaimed` still counts.
  acclaimIn(item) { try { return this.acclaimOf ? this.acclaimOf(item) || 0 : item?.acclaimed ? 0.6 : 0; } catch { return 0; } }
  // ---- Taste profile. Each signal spreads its weight over its genres (weighted by rarity):
  //   watched: observed playback only (>=120 s), bounded weight, half every 21 days; retries add no weight.
  //   «me gusta» +1.5 / «no me gusta» −1.5, fading slowly (half every 180 days).
  // Affinities are scaled to 0…1 (by the strongest like) and −1…0 (by the strongest dislike).
  // People (top-billed actors weigh more than the third one; directors) and sagas saturate instead:
  // one loved film already counts, a second one makes it sure. `acclaim`: how much more than the
  // catalogue offers them the owner goes for acclaimed titles (log of the ratio, −0.5…1).
  profile(scope = '') {
    if (this.profileCache?.[scope || 'global']) return this.profileCache[scope || 'global'];
    const votes = this.votes.filter(item => !scope || item.kind === scope);
    const genres = new Map(), kinds = new Map(), decades = new Map(), studios = new Map(), countries = new Map(), people = new Map(), sagas = new Map(), roles = new Map(), support = new Map();
    const add = (map, key, value) => key && map.set(key, (map.get(key) || 0) + value);
    let positive = 0, prized = 0;
    const signal = (item, weight) => {
      const list = [...new Set(strings(item.genres).map(genreLabel))];
      for (const name of list) add(genres, name, weight / Math.sqrt(list.length) * (this.rarity?.get(name) ?? 1));
      for (const name of strings(item.studios)) add(studios, name, weight);
      add(countries, item.country, weight * 0.7);
      add(kinds, item.kind, weight);
      const year = Number(String(item.year || '').slice(0, 4));
      if (year > 1900) add(decades, Math.floor(year / 10) * 10, weight * 0.5);
      for (const person of this.peopleIn(item)) {
        add(people, person.name, weight * billing(person));
        add(roles, person.name + '|' + person.role, Math.abs(weight));
        if (weight > 0) add(support, person.name, 1);
      }
      const saga = sagaOf(item);
      if (saga) sagas.set(saga.key, { weight: (sagas.get(saga.key)?.weight || 0) + weight, title: sagas.get(saga.key)?.title || item.title, sequel: saga.sequel || !!sagas.get(saga.key)?.sequel, kind: item.kind });
      if (weight > 0) { positive += weight; prized += weight * this.acclaimIn(item); }
    };
    const observed = this.entries.filter(entry => (!scope || entry.kind === scope) && entry.watched >= 120 && !this.voteOf(entry));
    const distinct = new Map();
    for (const entry of observed) { if (!distinct.has(tasteKey(entry))) distinct.set(tasteKey(entry), entry); }
    for (const entry of distinct.values()) {
      const days = Math.max(0, (this.now() - entry.updatedAt) / DAY);
      const engagement = entry.duration ? Math.min(1, (entry.watched || 0) / Math.min(entry.duration, 1800)) : 0.2;
      signal(entry, 0.65 * engagement * Math.pow(0.5, days / 21));
    }
    for (const vote of votes) signal(vote, RATING_WEIGHT[vote.vote] * Math.pow(0.5, Math.max(0, this.now() - vote.at) / DAY / 180));
    // Chosen tastes weigh like a couple of ratings each, and never fade.
    for (const pref of this.prefs) {
      add({ genre: genres, studio: studios, country: countries, person: people }[pref.type], pref.type === 'genre' ? genreLabel(pref.name) : pref.name, pref.value * 3);
      if (pref.type === 'person' && pref.value > 0) { add(support, pref.name, 2); add(roles, pref.name + '|cast', 0.1); }
    }
    // Likes and dislikes are scaled separately, so one «no me gusta» never dims the favourites.
    const scale = map => {
      const top = Math.max(0, ...map.values()), bottom = Math.min(0, ...map.values());
      return new Map([...map].map(([key, value]) => [key, value > 0 ? value / top : value < 0 ? -value / bottom : 0]).sort((a, b) => b[1] - a[1]));
    };
    const liked = votes.filter(vote => vote.vote > 0).length;
    const role = name => ((roles.get(name + '|director') || 0) > (roles.get(name + '|cast') || 0) ? 'director' : 'cast');
    const base = this.acclaimBase || 0;
    const result = { genres: scale(genres), kinds: scale(kinds), decades: scale(decades), studios: scale(studios), countries: scale(countries), liked, disliked: votes.length - liked,
      people: new Map([...people].map(([name, value]) => [name, saturate(value)]).sort((a, b) => b[1] - a[1])), roles: new Map([...people.keys()].map(name => [name, role(name)])), support,
      sagas: new Map([...sagas].map(([name, saga]) => [name, { ...saga, value: saturate(saga.weight * 1.5) }])),
      acclaim: positive && this.acclaimOf ? Math.max(-0.5, Math.min(1, Math.log((prized / positive + 0.03) / (base + 0.03)) / Math.log(4))) : 0,
      loved: votes.filter(vote => vote.vote === 2).length, watched: this.entries.filter(entry=>entry.watched>=120).length, prefs: this.prefs.length, signals: distinct.size + votes.length + this.prefs.length };
    this.profileCache ||= {}; this.profileCache[scope || 'global'] = result;
    return result;
  }
  // Estimated affinity (5–99), not a calibrated probability. Null until there are
  // at least two signals. Logistic over genre fit (mean + half the best), kind,
  // decade and the site's rating, pulled toward 50 % while there are few signals.
  match(item, profile = this.profile()) {
    if (!item) return { percent: null, reason: '' };
    const direct = this.voteOf(item);
    if (direct) return { percent: direct === 2 ? 99 : direct === 1 ? 90 : 5, reason: direct === 2 ? 'Lo marcaste: me encanta' : direct === 1 ? 'Lo marcaste: me gusta' : 'Lo marcaste: no es para mí' };
    // The learned model: a probability of liking it, with the facts that raised it.
    const learned = this.learned();
    if (learned) {
      const guess = learned.predict(item, this.modelContext());
      return { percent: Math.max(1, Math.min(99, Math.round(guess.p * 100))), reason: guess.reason, probability: Math.round(guess.p * 1000) / 1000 };
    }
    return this.affinity(item, profile);
  }
  // The earlier hand-tuned affinity: the fallback, and the baseline the model is measured against.
  affinity(item, profile = this.profile()) {
    if (!item) return { percent: null, reason: '' };
    const global = profile;
    const scoped = item.kind ? this.profile(item.kind) : null;
    if (scoped?.signals >= 2) profile = scoped;
    if (profile.signals < 2) return { percent: null, reason: '' };
    // Genres, kind and decade from what was seen of this kind, with a little of everything else
    // (an anime fan's taste for action says something about action films too).
    const mixed = (field, key) => (profile === global ? global[field].get(key) || 0 : 0.8 * (profile[field].get(key) || 0) + 0.2 * (global[field].get(key) || 0));
    const list = [...new Set(strings(item.genres).map(genreLabel))];
    const affinities = list.map(name => mixed('genres', name));
    const genre = affinities.length ? affinities.reduce((sum, value) => sum + value, 0) / affinities.length + 0.5 * Math.max(...affinities) : 0;
    const kind = profile.kinds.get(item.kind) || 0;
    const year = Number(String(item.year || '').slice(0, 4));
    const decade = year > 1900 ? mixed('decades', Math.floor(year / 10) * 10) : 0;
    const rating = Number(item.rating) > 0 ? Math.max(-1, Math.min(1, (Number(item.rating) - 6) / 4)) : 0;
    const studioList = strings(item.studios).map(name => profile.studios.get(name) || 0);
    const studio = studioList.length ? Math.max(...studioList.map(Math.abs)) * Math.sign(studioList.reduce((sum, value) => sum + value, 0)) : 0;
    const place = profile.countries.get(item.country) || 0;
    // People and sagas count from every kind: the actor of a film, the anime of a film's saga.
    const cast = this.peopleIn(item).map(person => ({ ...person, value: (global.people.get(person.name) || 0) * billing(person) }));
    const fan = cast.filter(person => person.value > 0).sort((a, b) => b.value - a.value)[0];
    const person = (fan?.value || 0) + Math.min(0, ...cast.map(entry => entry.value));
    const sagaKey = sagaOf(item), seen = sagaKey && global.sagas.get(sagaKey.key);
    const saga = seen && (seen.sequel || sagaKey.sequel || seen.kind !== item.kind) && normalizeTaste(seen.title) !== normalizeTaste(item.title) ? seen.value : 0;
    // Awards and critics: a small edge for any acclaimed title, more for an owner who goes for them.
    const prized = this.acclaimIn(item);
    const acclaim = prized * (0.2 + 0.8 * global.acclaim);
    // Neutral genres ≈ 50 %, every genre loved ≈ 95 %, disliked ones ≈ 5 %; studio and country nudge it.
    const z = 1.9 * genre + 0.35 * kind + 0.3 * decade + 0.35 * rating + 0.6 * studio + 0.5 * place + 1.1 * person + 1.4 * saga + 0.9 * acclaim - 0.35 - (list.length ? 0 : 0.4);
    // Few signals → stay near 50 %; the scale opens as the owner watches and rates more.
    const confidence = profile.signals / (profile.signals + 4);
    const percent = Math.max(5, Math.min(99, Math.round(50 + (100 / (1 + Math.exp(-z)) - 50) * confidence)));
    const best = list.map(name => [name, mixed('genres', name)]).filter(([, value]) => value > 0.25).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([name]) => name);
    const studioName = strings(item.studios).find(name => (profile.studios.get(name) || 0) > 0.25);
    const reason = [saga > 0.3 ? 'Porque viste ' + seen.title : '', fan?.value > 0.3 ? (fan.role === 'director' ? 'De ' : 'Con ') + fan.name : '',
      best.length ? 'Te gusta ' + best.join(' y ') : '', prized >= 0.5 && global.acclaim > 0.3 ? 'Premiada, como las que te gustan' : '', studioName || '', place > 0.25 ? 'de ' + item.country : ''].filter(Boolean).slice(0, 2).join(' · ');
    return { percent, reason };
  }
  // The most telling people for the owner (≥ 2 titles, or chosen in «Gustos»), to give them a row.
  favouritePeople(limit = 2) {
    const profile = this.profile();
    return [...profile.people].filter(([name, value]) => value > 0.45 && (profile.support.get(name) || 0) >= 2).slice(0, limit)
      .map(([name]) => ({ name, role: profile.roles.get(name) || 'cast', note: this.prefOf('person', name) > 0 ? 'Lo elegiste en Gustos' : 'Porque te gustan sus películas' }));
  }
  // Recent titles the owner clearly enjoyed («Porque viste…» anchors): rated well, finished, or watched
  // most of; one per saga, newest first.
  anchors(limit = 2) {
    const sagas = new Set(), out = [];
    const liked = [...this.entries.filter(entry => this.voteOf(entry) >= 0 && (this.voteOf(entry) > 0 || entry.finished || (entry.duration && entry.watched / entry.duration >= 0.6) || (entry.kind !== 'movie' && entry.watched >= 2400))),
      ...this.votes.filter(vote => vote.vote > 0).map(vote => ({ ...vote, updatedAt: vote.at }))].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    for (const entry of liked) {
      const key = sagaOf(entry)?.key || tasteKey(entry);
      if (!entry.genres?.length || sagas.has(key)) continue;
      sagas.add(key); out.push(entry);
      if (out.length >= limit) break;
    }
    return out;
  }
  // Titles most like `anchor` (genres, saga, people), the owner's match breaking ties; unseen only.
  similarTo(anchor, items, limit = 30) {
    const seen = new Set([...this.entries, ...this.votes].map(titleKey));
    const options = { people: item => this.peopleIn(item), rarity: this.rarity };
    return (Array.isArray(items) ? items : []).filter(item => item && !seen.has(titleKey(item)) && this.voteOf(item) >= 0)
      .map(item => ({ item, near: likeness(anchor, item, options) })).filter(entry => entry.near >= 0.4)
      .sort((a, b) => b.near + (b.item.match || 50) / 400 - (a.near + (a.item.match || 50) / 400)).slice(0, limit)
      .map(({ item }) => ({ ...item, reason: 'Porque viste ' + anchor.title }));
  }
  // Copies of the items with their match, vote and a short reason.
  scored(items, profile = this.profile()) {
    return (Array.isArray(items) ? items : []).filter(Boolean).map(item => {
      const { percent, reason } = this.match(item, profile);
      return { ...item, match: percent, matchReason: reason, vote: this.voteOf(item) };
    });
  }
  // Fresh titles not started yet, best match first; «Porque viste X» when a watched title shares genres.
  recommend(items, limit = 20) {
    const learned = this.learned();
    if (learned) return this.ranking(items, limit, learned);
    const profile = this.profile();
    if (profile.signals < 2) return [];
    const seen = new Set([...this.entries.map(entry => entry.key), ...this.votes.map(vote => vote.key)]);
    const seenTitles = new Set([...this.entries, ...this.votes].map(titleKey));
    const scored = [];
    (Array.isArray(items) ? items : []).forEach((item, index) => {
      if (!item || seen.has(entryKey(item)) || seenTitles.has(titleKey(item))) return;
      seenTitles.add(titleKey(item));
      const { percent, reason } = this.match(item, profile);
      if (percent === null || percent < 55) return;
      const because = this.entries.filter(entry => entry.watched >= 120 && this.voteOf(entry) >= 0).map(entry => ({ entry, shared: entry.genres.filter(name => item.genres?.includes(name)).length }))
        .filter(candidate => candidate.shared).sort((a, b) => b.shared - a.shared || b.entry.updatedAt - a.entry.updatedAt)[0];
      // The match's own reason when it names a saga or a person; else the watched title it echoes.
      const strong = /^(Porque viste|Con |De )/.test(reason), prized = this.acclaimIn(item);
      // Titles on award or critics' lists (acclaimed) get a small nudge, never past the owner's tastes.
      scored.push({ ...item, match: percent, matchReason: reason, score: percent + 6 / (1 + index / 40) + 6 * prized,
        reason: strong ? reason : because ? 'Porque viste ' + because.entry.title : prized >= 0.5 ? 'Premiada y va con tus gustos' : reason });
    });
    // Variety by maximal marginal relevance (Carbonell y Goldstein, 1998): each next title is the best
    // match minus how much it repeats the ones already picked (genres, saga, people, kind), so one
    // strong taste (horror films, a long anime) never fills the whole row.
    const pool = scored.sort((a, b) => b.score - a.score).slice(0, limit * 4), picked = [];
    const options = { people: item => this.peopleIn(item), rarity: this.rarity };
    const repeats = new Map(pool.map(item => [item, 0]));
    while (picked.length < limit && pool.length) {
      let at = 0;
      for (let index = 1; index < pool.length; index++) if (pool[index].score - 30 * repeats.get(pool[index]) > pool[at].score - 30 * repeats.get(pool[at])) at = index;
      const [next] = pool.splice(at, 1);
      picked.push(next);
      for (const item of pool) repeats.set(item, Math.max(repeats.get(item), likeness(item, next, options)));
    }
    return picked;
  }
  // «Tu ranking»: unseen titles by the model's probability, highest first, numbered. At most two per
  // franchise (first two words of the main title: «Dragon Ball …»); the order stays by probability.
  ranking(items, limit = 20, learned = this.learned()) {
    if (!learned) return [];
    const context = this.modelContext();
    const seen = new Set([...this.entries.map(entry => entry.key), ...this.votes.map(vote => vote.key)]);
    const seenTitles = new Set([...this.entries, ...this.votes].map(titleKey));
    // The same film under another name («Gladiator» rated, «Gladiador» on another site): same year and
    // the same director or lead actor.
    const work = item => { const year = String(item?.year || '').slice(0, 4); return year ? this.peopleIn(context.enrich(item)).filter(person => person.role === 'director' || person.order === 0).map(person => (item.kind === 'movie' ? 'movie' : 'show') + '|' + year + '|' + person.name) : []; };
    const works = new Set([...this.entries, ...this.votes].flatMap(work));
    const scored = [];
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || seen.has(entryKey(item)) || seenTitles.has(titleKey(item)) || this.voteOf(item) < 0 || work(item).some(key => works.has(key))) continue;
      // Without genres there is nothing to judge it by (most lists' titles found by search, 2026-11-18): left out.
      if (!strings(context.enrich(item).genres).length) continue;
      seenTitles.add(titleKey(item));
      scored.push({ item, ...learned.predict(item, context) });
    }
    scored.sort((a, b) => b.g - a.g);
    const sagas = new Map(), picked = [];
    for (const entry of scored) {
      const saga = franchiseOf(entry.item);
      if ((sagas.get(saga) || 0) >= 2) continue;
      sagas.set(saga, (sagas.get(saga) || 0) + 1);
      const rank = picked.length + 1, percent = Math.max(1, Math.min(99, Math.round(entry.p * 100)));
      picked.push({ ...entry.item, rank, match: percent, probability: Math.round(entry.p * 1000) / 1000, matchReason: entry.reason, score: entry.g,
        reason: rank + '. ' + percent + ' %' + (entry.reason ? ' · ' + entry.reason : '') });
      if (picked.length >= limit) break;
    }
    learned.saw(picked);
    return picked;
  }
  favouriteGenres(limit = 3) { return [...this.profile().genres].filter(([, value]) => value > 0.3).slice(0, limit).map(([name]) => name); }
  // For the «Gustos» screen.
  summary() {
    const profile = this.profile();
    const list = [...profile.genres].map(([name, value]) => ({ name, value: Math.round(value * 100) }));
    const top = map => [...map].filter(([, value]) => value > 0.05).slice(0, 5).map(([name, value]) => ({ name, value: Math.round(value * 100) }));
    return { model: 2, confidence: profile.signals >= 20 ? 'alta' : profile.signals >= 6 ? 'media' : 'inicial', scoreMeaning: 'Afinidad estimada; no es una probabilidad comprobada', liked: profile.liked, disliked: profile.disliked, loved: profile.loved, watched: profile.watched, prefs: profile.prefs, signals: profile.signals,
      genres: list.filter(entry => entry.value > 5).slice(0, 8), avoid: list.filter(entry => entry.value < -5).sort((a, b) => a.value - b.value).slice(0, 5),
      studios: top(profile.studios), countries: top(profile.countries), people: top(profile.people), acclaim: Math.round(profile.acclaim * 100),
      kinds: [...profile.kinds].map(([name, value]) => ({ name, value: Math.round(value * 100) })), ...this.modelSummary() };
  }
  // What the learned model knows and how well it was measured (`npm run holy:model-eval`).
  modelSummary() {
    const learned = this.learned();
    if (!learned) return {};
    const { positives, negatives, unlabeled, features, trainedAt, c } = learned.model;
    return { model: 3, scoreMeaning: 'Probabilidad estimada de que te guste, aprendida de lo que ves, dejas y calificas', learned: { positives, negatives, unlabeled, features, trainedAt, c: Math.round(c * 100) / 100, ...learned.top(6) }, evaluation: learned.measured() };
  }
}
