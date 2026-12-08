import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from './holy/library.mjs';
import { Catalog, factsFor } from './holy/catalog.mjs';
import { KnownLists } from './holy/known-lists.mjs';
import { Credits } from './holy/credits.mjs';
import { train, probability, signalsOf, titleOf, SETTINGS } from './holy/taste-model.mjs';

// `npm run holy:model-eval [biblioteca.json] [catalogo.json] [--save] [--json]`: how well the learned
// model predicts what the owner watches NEXT, compared with the earlier hand-tuned affinity.
// Out of sample and in time order (rolling origin): for each cut date, both are built only from what
// happened before it (votes, views, chosen tastes) and asked to rank the whole catalogue; the titles
// first rated or watched after the cut are the answer key.
//   gustó:    «me gusta/encanta», terminado o ≥ 60 % (series ≥ 40 min); also titles still being watched.
//   no gustó: «no es para mí», or a film left before 15 %.
// Metrics per cut, then pooled over every held-out title:
//   precision@k  liked titles among the first k of the ranking / k (all held-out liked titles count).
//   recall@k     share of the held-out liked titles that made the first k.
//   AUC catálogo chance that a liked title ranks above a random catalogue title (0.5 = azar).
//   AUC gustó/no chance that a liked title ranks above a disliked one (few «no» yet: noisy).
//   Brier        calibration of the model's probability on the held-out titles (lower is better).
// Reads local files only; no TV, no network.

const mean = values => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const round = (value, digits = 3) => (value === null || value === undefined ? null : Math.round(value * 10 ** digits) / 10 ** digits);
// Rank (1 = first) of each target among the candidates; ties share the middle place, so a flat
// score (everything 50 %) does not look good by luck of the order.
function placeOf(score, others) {
  let above = 0, same = 0;
  for (const value of others) { if (value > score) above++; else if (value === score) same++; }
  return 1 + above + same / 2;
}
function auc(good, bad) {
  if (!good.length || !bad.length) return null;
  let wins = 0;
  for (const a of good) for (const b of bad) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return wins / (good.length * bad.length);
}

// Labels of the full history with the time each became known (vote time or the last view).
export function labelled(data, now) {
  return signalsOf({ entries: data.entries || [], votes: data.votes || [] }, { now, settings: { ...SETTINGS, halfVote: 1e9, halfWatch: 1e9 } })
    .filter(example => example.why !== 'saltado').map(example => ({ key: titleOf(example.item), item: example.item, y: example.y, at: example.at || 0 }));
}

// One cut: train before `cut`, score the candidates, compare with the held-out labels.
export function evaluateCut(data, catalogue, cut, { facts = null, ks = [5, 10, 20], settings = SETTINGS, now = Date.now() } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'holy-model-eval-'));
  try {
    const before = { entries: (data.entries || []).filter(entry => (entry.updatedAt || 0) < cut).map(entry => ({ ...entry })),
      votes: (data.votes || []).filter(vote => (vote.at || 0) < cut).map(vote => ({ ...vote })), prefs: (data.prefs || []).filter(pref => (pref.at || 0) < cut) };
    const library = new Library(join(dir, 'l.json'), () => cut);
    Object.assign(library, before);
    library.learnCatalogue(catalogue, 'eval');
    if (facts) library.learnFacts(facts, 'eval');
    const context = library.modelContext();
    const history = new Set([...before.entries, ...before.votes].map(titleOf));
    const tests = labelled(data, now).filter(example => example.at >= cut && !history.has(example.key));
    // Candidates: every catalogue title not seen before the cut, one per title, plus the held-out ones.
    const pool = new Map();
    for (const item of catalogue) if (item?.title && item.genres?.length && !history.has(titleOf(item)) && !pool.has(titleOf(item))) pool.set(titleOf(item), item);
    for (const test of tests) if (!pool.has(test.key)) pool.set(test.key, test.item);
    const model = train(before, { catalogue, context, now: cut, settings });
    const usable = model.positives >= settings.minPositives;
    const modelScore = new Map(), oldScore = new Map(), modelP = new Map();
    for (const [key, item] of pool) {
      const target = { ...item, vote: 0 };
      if (usable) { const guess = probability(model, target, context, settings); modelScore.set(key, guess.g); modelP.set(key, guess.p); }
      oldScore.set(key, library.affinity(target).percent ?? 50);
    }
    const testKeys = new Set(tests.map(test => test.key));
    const inCatalogue = new Set(catalogue.map(titleOf));
    const measure = (scores, only = () => true) => {
      const liked = tests.filter(test => test.y === 1 && only(test)), disliked = tests.filter(test => test.y === 0 && only(test));
      if (!scores.size) return null;
      const background = [...scores].filter(([key]) => !testKeys.has(key)).map(([, value]) => value);
      const places = liked.map(test => placeOf(scores.get(test.key), [...scores].filter(([key]) => key !== test.key).map(([, value]) => value)));
      const ordered = [...scores].sort((a, b) => b[1] - a[1]);
      const likedKeys = new Set(liked.map(test => test.key));
      const at = Object.fromEntries(ks.flatMap(k => {
        const hits = ordered.slice(0, k).filter(([key]) => likedKeys.has(key)).length;
        return [['precision@' + k, hits / k], ['recall@' + k, liked.length ? places.filter(place => place <= k).length / liked.length : null]];
      }));
      return { ...at, mrr: mean(places.map(place => 1 / place)), medianPlace: places.length ? [...places].sort((a, b) => a - b)[Math.floor(places.length / 2)] : null,
        liked: liked.length, aucCatalogue: auc(liked.map(test => scores.get(test.key)), background),
        // Should stay well below aucCatalogue: a high value here means it recognises saved copies, not taste.
        aucDislikedCatalogue: auc(disliked.map(test => scores.get(test.key)), background), aucLikedDisliked: auc(liked.map(test => scores.get(test.key)), disliked.map(test => scores.get(test.key))), places };
    };
    const liked = tests.filter(test => test.y === 1), disliked = tests.filter(test => test.y === 0);
    const listed = test => inCatalogue.has(test.key);
    const brier = usable && tests.length ? mean(tests.map(test => (modelP.get(test.key) - test.y) ** 2)) : null;
    return { cut, train: { positives: model.positives, negatives: model.negatives, votes: before.votes.length, entries: before.entries.length }, candidates: pool.size,
      heldOut: { liked: liked.length, disliked: disliked.length }, model: usable ? { ...measure(modelScore), brier } : null, affinity: measure(oldScore),
      // Only the held-out titles the ranking could have shown (they are on the sites): the fair test.
      modelListed: usable ? measure(modelScore, listed) : null, affinityListed: measure(oldScore, listed),
      titles: tests.map(test => ({ listed: listed(test) ? 'sí' : '', title: test.item.title, kind: test.item.kind, label: test.y, modelP: usable ? round(modelP.get(test.key), 2) : null, affinity: oldScore.get(test.key) })) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// Several cuts at the quantiles of when the labels became known.
export function evaluate(data, catalogue, { facts = null, quantiles = [0.55, 0.7, 0.85], settings = SETTINGS, now = Date.now() } = {}) {
  const times = labelled(data, now).map(example => example.at).filter(Boolean).sort((a, b) => a - b);
  const cuts = [...new Set(quantiles.map(q => times[Math.floor(q * (times.length - 1))]).filter(Boolean))];
  const results = cuts.map(cut => evaluateCut(data, catalogue, cut, { facts, settings, now }));
  // Pooled over every held-out liked title of every cut (micro average); precision is per ranking.
  const pool = field => {
    const runs = results.filter(result => result[field]);
    if (!runs.length) return null;
    const keys = Object.keys(runs[0][field]).filter(key => key !== 'places');
    return Object.fromEntries(keys.map(key => [key, round(mean(runs.map(run => run[field][key]).filter(value => value !== null && value !== undefined)))]));
  };
  return { cuts: results, summary: { measuredAt: now, cuts: results.length, heldOutLiked: results.reduce((sum, run) => sum + run.heldOut.liked, 0), heldOutDisliked: results.reduce((sum, run) => sum + run.heldOut.disliked, 0),
    candidates: round(mean(results.map(run => run.candidates)), 0), model: pool('model'), affinity: pool('affinity'), modelListed: pool('modelListed'), affinityListed: pool('affinityListed'),
    random: { 'precision@10': round(mean(results.map(run => run.heldOut.liked / run.candidates))), aucCatalogue: 0.5 } } };
}

// The catalogue, people and awards as the server loads them, from copies (the real files stay untouched).
export function loadSources(catalogFile = '.local/holy-catalog.json') {
  const copy = mkdtempSync(join(tmpdir(), 'holy-model-catalog-'));
  try {
    writeFileSync(join(copy, 'c.json'), readFileSync(catalogFile));
    try { writeFileSync(join(copy, 'd.json'), readFileSync(catalogFile.replace('catalog', 'details'))); } catch { /* No details yet. */ }
    const catalog = new Catalog({ file: join(copy, 'c.json'), detailsFile: join(copy, 'd.json'), knownLists: null, credits: null });
    const lists = new KnownLists({ file: '.local/holy-known-lists.json' });
    const credits = new Credits({ file: '.local/holy-credits.json' });
    const items = catalog.items;
    // What the ranking can show: the catalogue and the lists' titles found on the sites (as Holy).
    // Only those with genres, as Library.ranking.
    const found = lists.foundItems().filter(item => item.genres?.length && !items.some(other => other.url === item.url));
    return { items: [...items, ...found], facts: factsFor(items, { credits, lists, withId: item => catalog.withId(item) }) };
  } finally { rmSync(copy, { recursive: true, force: true }); }
}

if (/[\\/]eval-holy-model\.mjs$/.test(process.argv[1] || '')) {
  const [libraryFile = '.local/holy-library.json', catalogFile = '.local/holy-catalog.json'] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
  const data = JSON.parse(readFileSync(libraryFile, 'utf8'));
  const { items, facts } = loadSources(catalogFile);
  const result = evaluate(data, items, { facts });
  for (const run of result.cuts) {
    console.log(`\nCorte ${new Date(run.cut).toISOString().slice(0, 16)} · entrenado con ${run.train.positives} gustó / ${run.train.negatives} no · ${run.candidates} candidatos · después: ${run.heldOut.liked} gustó, ${run.heldOut.disliked} no`);
    console.table(run.titles.map(row => ({ catálogo: row.listed, título: String(row.title).slice(0, 36), tipo: row.kind, real: row.label ? 'gustó' : 'no', modelo: row.modelP, afinidad: row.affinity })));
    const line = (name, metrics) => metrics && console.log(name.padEnd(9), ['liked', 'precision@10', 'recall@10', 'recall@20', 'mrr', 'aucCatalogue', 'aucDislikedCatalogue', 'aucLikedDisliked'].map(key => key + ' ' + (metrics[key] === null ? '—' : round(metrics[key], 2))).join('  '));
    line('modelo', run.model); line('afinidad', run.affinity); line('mod·cat', run.modelListed); line('afi·cat', run.affinityListed);
  }
  console.log('\nResumen:', JSON.stringify(result.summary, null, 2));
  if (process.argv.includes('--save')) writeFileSync('.local/holy-model-eval.json', JSON.stringify(result, null, 2) + '\n');
  if (process.argv.includes('--json')) console.log(JSON.stringify(result));
}
