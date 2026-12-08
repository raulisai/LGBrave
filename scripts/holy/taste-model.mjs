import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { genreLabel } from '../../src/holy-genres.js';

// Holy's learned taste model: the chance (0…1) that the owner likes a title, from what they watched,
// left, rated and skipped. Everything is local: no service, no key, no network.
//
// Each title becomes a sparse vector of named, countable facts (genre, kind × genre, decade, country,
// language/version, top-billed cast, director, studio, saga, the site's rating, awards). A weighted
// logistic regression is trained on the owner's history:
//   gustó (1)     «me encanta» (peso 3) / «me gusta» (2); terminado o ≥ 60 % (series ≥ 40 min),
//                 más peso al repetir o ver muchas horas; empezado y en curso (0,6).
//   no gustó (0)  «no es para mí» (3); película dejada antes del 15 % tras ≥ 2 min (1,2); mostrada en
//                 el ranking en ≥ 3 sesiones sin abrirla, o saltada al elegir una de más abajo.
//   sin etiqueta  una muestra fija del catálogo que no eligió (aprendizaje positivo-sin-etiqueta).
// Chosen tastes («Gustos») are priors: the weight of that genre/person/country starts there.
// It is retrained from the whole history whenever something changes (milliseconds for hundreds of
// titles), so it learns continuously, the same history gives the same model on every computer
// (the history is what syncs), and old signals fade (half-life 150 days for ratings, 75 for views).
// The classifier's output g(x) is turned into a probability of liking with Elkan & Noto (2008):
// p = g / c, c = mean g of held-out liked titles. Measured with `npm run holy:model-eval`.
const DAY = 86400000;
export const MODEL_VERSION = 1;
export const SETTINGS = { l2: 0.5, epochs: 300, rate: 0.35, unlabeled: 240, unlabeledShare: 1, halfVote: 150, halfWatch: 75, folds: 4, cap: 0.99, minPositives: 3 };
const VOTE = { 2: [1, 3], 1: [1, 2], '-1': [0, 3] };
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const list = value => (Array.isArray(value) ? value.filter(entry => typeof entry === 'string' && entry) : []);
export const plain = value => String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Same title on two sites (as Library's titleKey).
export const titleOf = item => plain(item?.title) + '|' + (item?.kind === 'movie' ? 'movie' : 'show');
const yearOf = item => { const year = Number(String(item?.year || '').slice(0, 4)); return year > 1900 && year < 2100 ? year : 0; };
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const sigmoid = z => 1 / (1 + Math.exp(-clamp(z, -30, 30)));
const FINISHED = (t, duration) => duration > 0 && (t >= duration * 0.92 || duration - t < 90);

// Sites spell countries in many ways («Ee. Uu.», «Espana», «Japon»): one key per country.
const COUNTRY = { 'ee uu': 'estados unidos', eeuu: 'estados unidos', usa: 'estados unidos', 'united states': 'estados unidos', 'corea': 'corea del sur', 'south korea': 'corea del sur', japan: 'japon', canada: 'canada', 'paises bajos': 'paises bajos', netherlands: 'paises bajos', mexico: 'mexico', uk: 'reino unido' };
const COUNTRY_NAME = { 'estados unidos': 'Estados Unidos', japon: 'Japón', 'corea del sur': 'Corea del Sur', espana: 'España', mexico: 'México', canada: 'Canadá', belgica: 'Bélgica', 'paises bajos': 'Países Bajos' };
export const countriesOf = item => [...new Set(String(item?.country || '').split(/[,/]/).map(plain).filter(Boolean).map(name => COUNTRY[name] || name))].slice(0, 4);
export const countryName = key => COUNTRY_NAME[key] || key.replace(/\b\w/g, letter => letter.toUpperCase());
const languagesOf = item => [...new Set(String(item?.language || '').split(/[·,/]/).map(plain).filter(Boolean))].slice(0, 3);

// The facts of one title. `context`: people(item) → [{ name, role, order }], acclaim(item) → 0…1,
// saga(item) → { key, title } | null, enrich(item) → the same title with what the catalogue knows.
// `drop`: fields read as missing (see FIELDS in train).
export function featuresOf(raw, context = {}, drop = null) {
  let item = context.enrich ? context.enrich(raw) : raw;
  if (drop?.size) { item = { ...item }; for (const field of drop) if (field !== 'people') item[field] = Array.isArray(item[field]) ? [] : ''; }
  const features = new Map();
  const put = (name, value) => { if (value) features.set(name, (features.get(name) || 0) + value); };
  const kind = item?.kind || 'movie';
  put('bias', 1);
  put('kind:' + kind, 1);
  const genres = [...new Set(list(item?.genres).map(genreLabel).filter(Boolean))];
  const share = genres.length ? 1 / Math.sqrt(genres.length) : 0;
  for (const name of genres) { put('genre:' + name, share); put('kg:' + kind + '|' + name, 0.6 * share); }
  const year = yearOf(item);
  if (year) { const decade = Math.floor(year / 10) * 10; put('decade:' + decade, 1); put('kd:' + kind + '|' + decade, 0.5); }
  const countries = countriesOf(item);
  for (const name of countries) put('country:' + name, 1 / Math.sqrt(countries.length));
  const languages = languagesOf(item);
  for (const name of languages) put('lang:' + name, 0.5 / languages.length);
  const studios = list(item?.studios).slice(0, 4);
  for (const name of studios) put('studio:' + name, 1 / Math.sqrt(studios.length));
  let people = [];
  try { people = drop?.has('people') ? [] : context.people?.(item) || []; } catch { people = []; }
  for (const person of people) put((person.role === 'director' ? 'dir:' : 'cast:') + person.name, person.role === 'director' ? 1 : [1, 0.7, 0.5][person.order] ?? 0.4);
  const saga = context.saga?.(item);
  if (saga?.key) put('saga:' + saga.key, 1);
  const rating = Number(item?.rating);
  if (rating > 0 && rating <= 10) put('rating', clamp((rating - 6.5) / 2, -1, 1));
  let acclaim = 0;
  try { acclaim = Number(context.acclaim?.(item)) || 0; } catch { acclaim = 0; }
  put('acclaim', clamp(acclaim, 0, 1));
  return features;
}

// How a watched title reads as a label (null: says nothing yet).
export function watchLabel(entry, now = Date.now()) {
  const watched = entry?.watched || 0, duration = entry?.duration || 0, plays = Math.max(1, entry?.plays || 1);
  if (!entry || watched < 120) return null;
  const share = duration ? watched / duration : 0;
  if (entry.finished || FINISHED(entry.t, duration) || share >= 0.6 || (entry.kind !== 'movie' && watched >= 2400)) {
    // Coming back (plays) and long series (hours watched) make it surer.
    return { y: 1, w: 1.5 + Math.min(1, Math.log1p(plays - 1) / 3) + (entry.kind === 'movie' ? 0 : Math.min(1, watched / 36000)), why: 'visto' };
  }
  // A film left early and not resumed for a day: not for them (a broken player stops before 2 min).
  if (entry.kind === 'movie' && duration > 1800 && share < 0.15 && now - (entry.updatedAt || 0) > DAY) return { y: 0, w: 1.2, why: 'dejado' };
  return { y: 1, w: 0.6, why: 'viendo' };
}

// Labelled examples from the history, one per title (the latest rating wins over what was watched).
export function signalsOf({ entries = [], votes = [] } = {}, { now = Date.now(), exposures = {}, settings = SETTINGS } = {}) {
  const fade = (at, half) => Math.max(0.35, Math.pow(0.5, Math.max(0, now - (at || now)) / DAY / half));
  const out = new Map();
  for (const vote of [...votes].sort((a, b) => (a.at || 0) - (b.at || 0))) {
    const rule = VOTE[vote.vote];
    if (rule) out.set(titleOf(vote), { item: vote, y: rule[0], w: rule[1] * fade(vote.at, settings.halfVote), at: vote.at || 0, why: vote.vote > 0 ? 'voto' : 'voto-no' });
  }
  const rated = new Set(out.keys());
  for (const entry of entries) {
    const key = titleOf(entry);
    if (rated.has(key)) continue;
    const label = watchLabel(entry, now);
    if (!label) continue;
    const example = { item: entry, y: label.y, w: label.w * fade(entry.updatedAt, settings.halfWatch), at: entry.updatedAt || 0, why: label.why };
    // Two sites of the same title: the strongest signal.
    if (!out.has(key) || out.get(key).w < example.w) out.set(key, example);
  }
  const history = new Set([...entries, ...votes].map(titleOf));
  for (const [key, seen] of Object.entries(exposures)) {
    if (history.has(key) || out.has(key) || !record(seen?.item)) continue;
    const strength = Math.max(0, (seen.sessions || 0) - 2) * 0.25 + (seen.above || 0) * 0.35;
    if ((seen.sessions || 0) >= 3 || (seen.above || 0) >= 2) out.set(key, { item: seen.item, y: 0, w: Math.min(1, strength), at: seen.last || 0, why: 'saltado' });
  }
  return [...out.values()];
}

// Chosen tastes as priors on the weights.
export function priorsOf(prefs = []) {
  const priors = new Map();
  for (const pref of prefs) {
    const value = 0.8 * (pref.value > 0 ? 1 : -1);
    if (pref.type === 'genre') priors.set('genre:' + genreLabel(pref.name), value);
    else if (pref.type === 'country') for (const name of countriesOf({ country: pref.name })) priors.set('country:' + name, value);
    else if (pref.type === 'studio') priors.set('studio:' + pref.name, value);
    else if (pref.type === 'person') { priors.set('cast:' + pref.name, value); priors.set('dir:' + pref.name, value); }
  }
  return priors;
}

// A stable sample of the catalogue (same titles on every computer, whatever the order).
const hash = text => { let value = 2166136261; for (let index = 0; index < text.length; index++) value = Math.imul(value ^ text.charCodeAt(index), 16777619); return value >>> 0; };
export function unlabeledSample(catalogue, exclude, size) {
  const seen = new Set();
  return (Array.isArray(catalogue) ? catalogue : []).filter(item => {
    const key = titleOf(item);
    return item?.title && !exclude.has(key) && !seen.has(key) && seen.add(key);
  }).map(item => [hash(titleOf(item)), item]).sort((a, b) => a[0] - b[0]).slice(0, size).map(([, item]) => item);
}

// Weighted logistic regression, full batch with AdaGrad, L2 pulling each weight towards its prior
// (0 unless chosen in «Gustos»; the intercept is free). Deterministic.
export function fit(examples, { priors = new Map(), l2 = SETTINGS.l2, epochs = SETTINGS.epochs, rate = SETTINGS.rate } = {}) {
  const index = new Map(), names = [];
  const id = name => { if (!index.has(name)) { index.set(name, names.length); names.push(name); } return index.get(name); };
  for (const name of priors.keys()) id(name);
  const rows = examples.map(example => ({ ids: [...example.x.keys()].map(id), values: [...example.x.values()], y: example.y, w: example.w }));
  const size = names.length, weights = new Float64Array(size), mean = new Float64Array(size), squares = new Float64Array(size);
  for (const [name, value] of priors) { weights[index.get(name)] = value; mean[index.get(name)] = value; }
  const bias = index.get('bias');
  for (let epoch = 0; epoch < epochs; epoch++) {
    const gradient = new Float64Array(size);
    for (const row of rows) {
      let z = 0;
      for (let k = 0; k < row.ids.length; k++) z += weights[row.ids[k]] * row.values[k];
      const error = row.w * (sigmoid(z) - row.y);
      for (let k = 0; k < row.ids.length; k++) gradient[row.ids[k]] += error * row.values[k];
    }
    for (let j = 0; j < size; j++) {
      if (j !== bias) gradient[j] += l2 * (weights[j] - mean[j]);
      squares[j] += gradient[j] * gradient[j];
      if (squares[j]) weights[j] -= rate * gradient[j] / Math.sqrt(squares[j]);
    }
  }
  return new Map(names.map((name, j) => [name, weights[j]]).filter(([, value]) => Math.abs(value) > 1e-6));
}
export const scoreOf = (weights, features) => { let z = 0; for (const [name, value] of features) z += (weights.get(name) || 0) * value; return z; };

// How often each field is missing among these titles (0…1).
export const FIELDS = ['year', 'country', 'rating', 'language', 'studios', 'people'];
export function presence(items, context = {}) {
  const counts = Object.fromEntries(FIELDS.map(field => [field, 0]));
  for (const raw of items) {
    const item = context.enrich ? context.enrich(raw) : raw;
    if (!yearOf(item)) counts.year++;
    if (!countriesOf(item).length) counts.country++;
    if (!(Number(item?.rating) > 0)) counts.rating++;
    if (!languagesOf(item).length) counts.language++;
    if (!list(item?.studios).length) counts.studios++;
    let people = [];
    try { people = context.people?.(item) || []; } catch { people = []; }
    if (!people.length) counts.people++;
  }
  return Object.fromEntries(FIELDS.map(field => [field, items.length ? counts[field] / items.length : 0]));
}

// Trains on a history. `catalogue`: the titles on the sites (for the unlabeled sample).
export function train({ entries = [], votes = [], prefs = [] } = {}, { catalogue = [], context = {}, now = Date.now(), exposures = {}, settings = SETTINGS } = {}) {
  const labelled = signalsOf({ entries, votes }, { now, exposures, settings });
  const positives = labelled.filter(example => example.y === 1);
  const priors = priorsOf(prefs);
  const history = new Set([...entries, ...votes, ...labelled.map(example => example.item)].map(titleOf));
  const sample = unlabeledSample(catalogue, history, settings.unlabeled);
  const positiveWeight = positives.reduce((sum, example) => sum + example.w, 0);
  const each = sample.length ? settings.unlabeledShare * Math.max(positiveWeight, 1) / sample.length : 0;
  // Saved titles often lack what catalogue cards always carry (year, rating, country, cast: most were
  // opened from a search). Left alone, the model would learn «has a rating → not watched», i.e. which
  // copy a title came from, not taste. So each catalogue sample misses a field as often as the
  // labelled titles do (stable per title and field).
  const missing = presence(labelled.map(example => example.item), context);
  const drop = item => new Set(FIELDS.filter(field => hash(titleOf(item) + '|' + field) / 4294967296 < missing[field]));
  const rows = [...labelled.map(example => ({ ...example, x: featuresOf(example.item, context) })), ...sample.map(item => ({ item, y: 0, w: each, x: featuresOf(item, context, drop(item)), why: 'catalogo' }))];
  const options = { priors, l2: settings.l2, epochs: settings.epochs, rate: settings.rate };
  const weights = fit(rows, options);
  // Calibration from scores the model gives titles it did not see (4 folds by a stable hash):
  //   c  mean g of held-out liked titles (Elkan y Noto, 2008);
  //   prior: share of the catalogue that is the owner's kind of title, mean of min(1, g / c) over it;
  //   Platt (1999): p = σ(a·z + b) fitted with the liked titles weighing `prior` and the catalogue
  //   (and explicit «no») `1 − prior`. Unlike g / c it does not pile up at 100 %.
  let c = 0.5, prior = 0.1, platt = { a: 1, b: 0 };
  if (positives.length >= settings.minPositives) {
    const held = new Array(rows.length);
    for (let fold = 0; fold < settings.folds; fold++) {
      const out = row => hash(titleOf(row.item)) % settings.folds === fold;
      if (!rows.some(out)) continue;
      const partial = fit(rows.filter(row => !out(row)), options);
      rows.forEach((row, index) => { if (out(row)) held[index] = scoreOf(partial, row.x); });
    }
    const scored = rows.map((row, index) => ({ ...row, z: held[index] ?? scoreOf(weights, row.x) }));
    const liked = scored.filter(row => row.y === 1), unlabeled = scored.filter(row => row.why === 'catalogo'), refused = scored.filter(row => row.y === 0 && row.why !== 'catalogo');
    const total = list => list.reduce((sum, row) => sum + row.w, 0) || 1;
    c = clamp(liked.reduce((sum, row) => sum + row.w * sigmoid(row.z), 0) / total(liked), 0.05, 1);
    prior = unlabeled.length ? clamp(unlabeled.reduce((sum, row) => sum + Math.min(1, sigmoid(row.z) / c), 0) / unlabeled.length, 0.02, 0.6) : 0.1;
    const negativeShare = refused.length ? 0.8 : 1;
    platt = calibrate([
      ...liked.map(row => ({ z: row.z, y: 1, w: prior * row.w / total(liked) })),
      ...unlabeled.map(row => ({ z: row.z, y: 0, w: (1 - prior) * negativeShare * row.w / total(unlabeled) })),
      ...refused.map(row => ({ z: row.z, y: 0, w: (1 - prior) * (1 - negativeShare) * row.w / total(refused) }))]);
  }
  return { weights, c, prior, platt, positives: positives.length, negatives: labelled.length - positives.length, unlabeled: sample.length, examples: rows.length, features: weights.size,
    missing, signals: labelled.map(example => ({ title: example.item.title, kind: example.item.kind, y: example.y, w: Math.round(example.w * 100) / 100, why: example.why })) };
}

// Two-parameter logistic fit of y on z (Newton, a slight pull towards a = 1, b = 0; a ≥ 0 keeps it monotone).
export function calibrate(points) {
  let a = 1, b = 0;
  for (let step = 0; step < 50; step++) {
    let ga = 0.01 * (a - 1), gb = 0.01 * b, haa = 0.01, hab = 0, hbb = 0.01;
    for (const { z, y, w } of points) {
      const p = sigmoid(a * z + b), r = w * p * (1 - p);
      ga += w * (p - y) * z; gb += w * (p - y); haa += r * z * z; hab += r * z; hbb += r;
    }
    const det = haa * hbb - hab * hab;
    if (!(Math.abs(det) > 1e-12)) break;
    const da = (hbb * ga - hab * gb) / det, db = (haa * gb - hab * ga) / det;
    a = Math.max(0, a - da); b -= db;
    if (Math.abs(da) + Math.abs(db) < 1e-7) break;
  }
  return { a, b };
}

// Probability of liking and the raw classifier score.
export function probability(model, item, context = {}, settings = SETTINGS) {
  const features = featuresOf(item, context);
  const z = scoreOf(model.weights, features), g = sigmoid(z);
  const platt = model.platt || { a: 1, b: 0 };
  return { p: clamp(sigmoid(platt.a * z + platt.b), 0.01, settings.cap), g, features };
}

// A short Spanish reason from the facts that pushed this title up most: «por Denis Villeneuve,
// ciencia ficción 2010s». Only facts that really raised it (contribution > 0.12).
export function explain(model, features, item = {}, context = {}) {
  const parts = [...features].map(([name, value]) => [name, (model.weights.get(name) || 0) * value]).filter(([name, value]) => value > 0.12 && !/^(bias|kind:|lang:)/.test(name)).sort((a, b) => b[1] - a[1]);
  const pick = prefix => parts.find(([name]) => name.startsWith(prefix));
  const out = [];
  const person = parts.find(([name]) => /^(dir|cast):/.test(name));
  const saga = pick('saga:');
  if (saga) { const title = context.sagaTitle?.(saga[0].slice(5)); out.push(title ? 'porque viste ' + title : 'de la saga que te gusta'); }
  if (person) out.push((person[0].startsWith('dir:') ? 'por ' : 'con ') + person[0].replace(/^(dir|cast):/, ''));
  const genre = parts.find(([name]) => /^(genre|kg):/.test(name));
  const decade = parts.find(([name]) => /^(decade|kd):/.test(name));
  const genreName = genre ? genre[0].replace(/^genre:|^kg:[^|]+\|/, '') : '';
  const decadeName = decade ? decade[0].replace(/^decade:|^kd:[^|]+\|/, '') + 's' : '';
  if (genreName || decadeName) out.push([genreName.toLowerCase(), decadeName].filter(Boolean).join(' '));
  const country = pick('country:');
  if (country && out.length < 3) out.push('de ' + countryName(country[0].slice(8)));
  const studio = pick('studio:');
  if (studio && out.length < 3) out.push(studio[0].slice(7));
  if (pick('acclaim') && out.length < 3) out.push('premiada');
  if (pick('rating') && out.length < 2 && Number(item.rating) >= 7) out.push('bien calificada');
  return out.slice(0, 3).join(', ').replace(/^./, letter => letter.toUpperCase());
}

// The model that lives with the library: trains when the history changes, remembers what the
// ranking showed (to learn what was skipped) and keeps itself in `.local/holy-taste-model.json`.
export class TasteModel {
  constructor({ file = '.local/holy-taste-model.json', evaluationFile = file.replace(/taste-model.json$/, 'model-eval.json'), now = () => Date.now(), settings = SETTINGS, persist = true } = {}) {
    Object.assign(this, { file, evaluationFile, now, settings, persist, key: '', model: null, exposureVersion: 0, savedAt: 0 });
    let data = {};
    try { if (persist && existsSync(file)) data = JSON.parse(readFileSync(file, 'utf8')); } catch { data = {}; }
    if (!record(data) || data.v !== MODEL_VERSION) data = {};
    // titleKey → { item, sessions, last, above }: what the ranking showed and was not chosen.
    this.exposures = record(data.exposures) ? data.exposures : {};
    this.lastRanking = record(data.lastRanking) && Array.isArray(data.lastRanking.keys) ? data.lastRanking : null;
    // The weights of the last training, so the first page after a restart already has them.
    if (record(data.model) && record(data.model.weights)) this.model = { ...data.model, weights: new Map(Object.entries(data.model.weights).filter(([, value]) => Number.isFinite(value))) };
  }
  get ready() { return !!this.model && this.model.positives >= this.settings.minPositives; }
  update(state, { catalogue, context, key }) {
    const full = key + '|' + this.exposureVersion;
    if (full === this.key && this.model) return this.model;
    const started = Date.now();
    this.model = { ...train(state, { catalogue, context, now: this.now(), exposures: this.exposures, settings: this.settings }), trainedAt: this.now() };
    this.model.ms = Date.now() - started;
    this.key = full;
    this.save();
    return this.model;
  }
  predict(item, context) {
    if (!this.ready) return null;
    const { p, g, features } = probability(this.model, item, context, this.settings);
    return { p, g, reason: explain(this.model, features, item, context) };
  }
  // What the ranking showed this session (the first `size` places). A new session counts after 30 min.
  saw(ranking, size = 12) {
    const now = this.now(), keys = [];
    for (const item of ranking.slice(0, size)) {
      const key = titleOf(item);
      keys.push(key);
      const seen = this.exposures[key] || { sessions: 0, above: 0, last: 0 };
      if (now - (seen.last || 0) > 30 * 60000) {
        const before = seen.sessions >= 3;
        seen.sessions = (seen.sessions || 0) + 1;
        if (!before && seen.sessions >= 3) this.exposureVersion++;
      }
      seen.last = now;
      seen.item = { title: item.title, kind: item.kind, url: item.url, source: item.source, year: item.year, country: item.country, language: item.language, genres: list(item.genres).slice(0, 8), studios: list(item.studios).slice(0, 4), rating: item.rating || '' };
      this.exposures[key] = seen;
    }
    this.lastRanking = { at: now, keys };
    const entries = Object.entries(this.exposures).sort((a, b) => (b[1].last || 0) - (a[1].last || 0)).slice(0, 600);
    this.exposures = Object.fromEntries(entries);
    this.save(false);
  }
  // A title was opened: if it was in the last ranking (≤ 12 h), the ones above it were passed over.
  chose(item) {
    const ranking = this.lastRanking;
    if (!ranking || this.now() - ranking.at > 12 * 3600000) return;
    const place = ranking.keys.indexOf(titleOf(item));
    if (place <= 0) return;
    for (const key of ranking.keys.slice(0, place)) if (this.exposures[key]) this.exposures[key].above = (this.exposures[key].above || 0) + 1;
    this.lastRanking = { ...ranking, keys: ranking.keys.slice(place + 1) };
    this.exposureVersion++;
    this.save(true);
  }
  // Written at most once a minute unless something important changed.
  save(force = true) {
    if (!this.persist || (!force && this.now() - this.savedAt < 60000)) return;
    this.savedAt = this.now();
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const model = this.model && { ...this.model, weights: Object.fromEntries([...this.model.weights].map(([name, value]) => [name, Math.round(value * 1e5) / 1e5])) };
      writeFileSync(this.file + '.tmp', JSON.stringify({ v: MODEL_VERSION, savedAt: this.savedAt, model, exposures: this.exposures, lastRanking: this.lastRanking }) + '\n', { mode: 0o600 });
      renameSync(this.file + '.tmp', this.file);
    } catch { /* A full disk never stops recommendations. */ }
  }
  // The last measurement (`npm run holy:model-eval -- --save`), re-read when the file changes.
  measured() {
    try {
      const stamp = statSync(this.evaluationFile).mtimeMs;
      if (this.measuredCache?.stamp !== stamp) { const data = JSON.parse(readFileSync(this.evaluationFile, 'utf8')); this.measuredCache = { stamp, summary: record(data?.summary) ? data.summary : null }; }
      return this.measuredCache.summary;
    } catch { return null; }
  }
  // The strongest learned facts, for «Gustos» (positive and negative).
  top(limit = 8) {
    if (!this.model) return { likes: [], avoids: [] };
    const label = name => name.replace(/^genre:/, '').replace(/^kg:([^|]+)\|/, '$1 · ').replace(/^decade:(\d+)/, '$1s').replace(/^kd:([^|]+)\|(\d+)/, '$1 · $2s')
      .replace(/^country:(.+)/, (_, key) => countryName(key)).replace(/^dir:/, 'Director: ').replace(/^cast:/, '').replace(/^studio:/, '').replace(/^saga:/, 'Saga: ').replace(/^lang:/, 'Idioma: ');
    const facts = [...this.model.weights].filter(([name]) => !/^(bias|source:|nogenre|rating|acclaim)/.test(name));
    const shape = ([name, value]) => ({ name: label(name), value: Math.round(value * 100) / 100 });
    return { likes: facts.filter(([, value]) => value > 0.05).sort((a, b) => b[1] - a[1]).slice(0, limit).map(shape), avoids: facts.filter(([, value]) => value < -0.05).sort((a, b) => a[1] - b[1]).slice(0, limit).map(shape) };
  }
}
