import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library, franchiseOf } from './holy/library.mjs';
import { TasteModel, featuresOf, watchLabel, signalsOf, train, probability, calibrate, countriesOf, explain, priorsOf, SETTINGS } from './holy/taste-model.mjs';
import { evaluateCut } from './eval-holy-model.mjs';
import { renumber } from '../src/holy.js';

// The learned taste model (scripts/holy/taste-model.mjs): features, labels, training, calibration,
// the numbered ranking, what it learns from skipped titles, persistence and the time-ordered measure.
const dir = mkdtempSync(join(tmpdir(), 'holy-model-'));
let passed = 0;
const check = async (name, fn) => { try { await fn(); passed++; } catch (error) { error.message = name + ': ' + error.message; throw error; } };
const NOW = Date.parse('2026-11-18T12:00:00Z');
const DAY = 86400000;
const url = title => 'https://x.test/' + encodeURIComponent(title);
const title = (name, genres, extra = {}) => ({ key: url(name), url: url(name), title: name, kind: 'movie', genres, year: '2015', country: 'Ee. Uu.', rating: '7', ...extra });
const seen = (name, genres, extra = {}) => ({ ...title(name, genres), t: 5900, duration: 6000, watched: 5800, plays: 1, finished: true, updatedAt: NOW - 2 * DAY, ...extra });
// Who directed what, as Credits would say.
const directors = { 'Arrival': 'Denis Villeneuve', 'Dune': 'Denis Villeneuve', 'Sicario': 'Denis Villeneuve', 'Blade Runner 2049': 'Denis Villeneuve' };
const people = item => (directors[item.title] ? [{ name: directors[item.title], role: 'director', order: 0 }] : []);
// A small catalogue: science fiction, comedies and dramas of several decades.
const catalogue = [
  ...['Interstellar', 'Gravity', 'Moon', 'Ex Machina', 'Annihilation', 'Solaris', 'Contact', 'Sunshine', 'Looper', 'Primer'].map((name, index) => title(name, ['Ciencia ficción', index % 2 ? 'Drama' : 'Suspenso'], { year: String(2000 + index * 2) })),
  ...['Risas 1', 'Risas 2', 'Risas 3', 'Risas 4', 'Risas 5', 'Risas 6', 'Risas 7', 'Risas 8', 'Risas 9', 'Risas 10', 'Risas 11', 'Risas 12'].map((name, index) => title(name, ['Comedia', 'Familia'], { year: String(1990 + index) })),
  ...['Drama 1', 'Drama 2', 'Drama 3', 'Drama 4', 'Drama 5', 'Drama 6', 'Drama 7', 'Drama 8'].map(name => title(name, ['Drama', 'Romance'], { country: 'Francia' })),
  title('Blade Runner 2049', ['Ciencia ficción', 'Drama'], { year: '2017' }), title('Sicario', ['Crimen', 'Suspenso'], { year: '2015' })
];
const history = () => ({
  entries: [seen('Arrival', ['Ciencia ficción', 'Drama'], { year: '2016' }), seen('Dune', ['Ciencia ficción', 'Aventura'], { year: '2021' }), seen('Tenet', ['Ciencia ficción', 'Acción'], { year: '2020' }),
    seen('Comedia mala', ['Comedia'], { watched: 400, t: 400, finished: false })],
  votes: [{ key: url('Comedia tonta'), url: url('Comedia tonta'), title: 'Comedia tonta', kind: 'movie', genres: ['Comedia', 'Familia'], vote: -1, at: NOW - 3 * DAY },
    { key: url('Matrix'), url: url('Matrix'), title: 'Matrix', kind: 'movie', genres: ['Ciencia ficción', 'Acción'], year: '1999', vote: 2, at: NOW - 4 * DAY }],
  prefs: []
});
const context = { people };

try {
  await check('Cada título se vuelve hechos contables: género, tipo × género, década, país, director, idioma', () => {
    const features = featuresOf(title('Dune', ['Ciencia ficción', 'Aventura'], { year: '2021', country: 'Ee. Uu., Canada', language: 'Latino · Subtitulado' }), context);
    for (const name of ['bias', 'kind:movie', 'genre:Ciencia ficción', 'kg:movie|Aventura', 'decade:2020', 'kd:movie|2020', 'country:estados unidos', 'country:canada', 'lang:latino', 'lang:subtitulado', 'dir:Denis Villeneuve', 'rating']) assert.ok(features.has(name), name);
    // Countries spelt in several ways are one.
    assert.deepEqual(countriesOf({ country: 'Ee. Uu.' }), countriesOf({ country: 'Estados Unidos' }));
    assert.deepEqual(countriesOf({ country: 'Japon, Ee. Uu.' }), ['japon', 'estados unidos']);
  });
  await check('Las etiquetas salen de lo que de verdad pasó: votos, terminado, dejado a medias, reproductor roto', () => {
    assert.equal(watchLabel(seen('a', [])).y, 1);
    assert.equal(watchLabel(seen('b', [], { watched: 400, t: 400, finished: false })).y, 0);
    assert.equal(watchLabel(seen('c', [], { watched: 30, t: 30, finished: false })), null, 'menos de 2 min: el reproductor pudo fallar');
    assert.equal(watchLabel(seen('d', [], { watched: 400, t: 400, finished: false, updatedAt: NOW - 3600000 }), NOW).y, 1, 'dejado hace una hora: puede volver');
    const often = watchLabel(seen('e', [], { plays: 6 })), once = watchLabel(seen('f', []));
    assert.ok(often.w > once.w, 'volver a verla pesa más');
    const series = watchLabel({ ...seen('g', []), kind: 'anime', duration: 1400, watched: 30000, t: 600, finished: false });
    assert.ok(series.y === 1 && series.w > once.w, 'muchas horas de una serie pesan más');
    const signals = signalsOf({ entries: [seen('Coda', ['Drama'])], votes: [{ title: 'Coda', kind: 'movie', vote: -1, at: NOW }] }, { now: NOW });
    assert.equal(signals.length, 1); assert.equal(signals[0].y, 0, 'el voto manda sobre lo visto');
  });
  await check('Lo mostrado una y otra vez sin abrirlo, o saltado al elegir otro más abajo, cuenta como un «no» suave', () => {
    const shown = { 'risas 1|movie': { item: title('Risas 1', ['Comedia']), sessions: 4, above: 0, last: NOW }, 'moon|movie': { item: title('Moon', ['Ciencia ficción']), sessions: 1, above: 0, last: NOW } };
    const signals = signalsOf(history(), { now: NOW, exposures: shown });
    const risas = signals.find(signal => signal.item.title === 'Risas 1');
    assert.ok(risas && risas.y === 0 && risas.w > 0 && risas.w <= 1);
    assert.ok(!signals.some(signal => signal.item.title === 'Moon'), 'una sola vez no dice nada');
  });
  await check('El modelo aprende: ciencia ficción y Villeneuve arriba, comedias abajo, con probabilidad no saturada', () => {
    const model = train(history(), { catalogue, context, now: NOW });
    const p = name => probability(model, catalogue.find(item => item.title === name), context).p;
    assert.ok(model.positives >= 3 && model.negatives >= 2, JSON.stringify(model));
    assert.ok(p('Blade Runner 2049') > p('Interstellar'), 'el director suma');
    assert.ok(p('Interstellar') > p('Drama 1') && p('Interstellar') > 2 * p('Risas 1'), `${p('Interstellar')} > ${p('Drama 1')}, ${p('Risas 1')}`);
    assert.ok(p('Risas 1') < 0.3, 'comedias: poco probable');
    const all = catalogue.map(item => probability(model, item, context).p);
    assert.ok(all.every(value => value > 0 && value < 1));
    assert.ok(all.filter(value => value >= 0.95).length <= 3, 'la calibración no apila todo en 97 %');
  });
  await check('Mismo historial → mismo modelo, en cualquier orden (así coincide en todas las computadoras)', () => {
    const a = train(history(), { catalogue, context, now: NOW });
    const b = train(history(), { catalogue: [...catalogue].reverse(), context, now: NOW });
    assert.deepEqual([...a.weights].sort(), [...b.weights].sort());
  });
  await check('No aprende de qué copia viene un título: lo visto sin calificación no hunde lo calificado', () => {
    // Watched titles saved without year/rating (opened from a search) against catalogue cards that
    // always carry them. Without the matched dropout «has a rating» alone separated them.
    const bare = history();
    bare.entries = bare.entries.map(entry => ({ ...entry, rating: '', year: '' }));
    bare.votes = bare.votes.map(vote => ({ ...vote, rating: '', year: '' }));
    const model = train(bare, { catalogue, context, now: NOW });
    assert.ok(Math.abs(model.weights.get('rating') || 0) < 0.35, 'peso de la calificación ' + model.weights.get('rating'));
    const withRating = probability(model, title('Nueva', ['Ciencia ficción'], { rating: '7.5' }), context).p;
    const without = probability(model, title('Nueva', ['Ciencia ficción'], { rating: '', year: '' }), context).p;
    assert.ok(Math.abs(withRating - without) < 0.2, `${withRating} ≈ ${without}`);
  });
  await check('Los gustos elegidos son el punto de partida de su peso', () => {
    const base = train(history(), { catalogue, context, now: NOW });
    const chosen = train({ ...history(), prefs: [{ type: 'genre', name: 'Romance', value: 1, at: NOW }] }, { catalogue, context, now: NOW });
    const drama = catalogue.find(item => item.title === 'Drama 2');
    assert.ok(probability(chosen, drama, context).p > probability(base, drama, context).p);
    assert.equal(priorsOf([{ type: 'person', name: 'Denis Villeneuve', value: 1 }]).get('dir:Denis Villeneuve'), 0.8);
  });
  await check('El motivo nombra lo que la subió: «Por Denis Villeneuve, ciencia ficción 2010s»', () => {
    const model = train(history(), { catalogue, context, now: NOW });
    const item = catalogue.find(entry => entry.title === 'Blade Runner 2049');
    const reason = explain(model, featuresOf(item, context), item, context);
    assert.match(reason, /^Por Denis Villeneuve/);
    assert.match(reason, /ciencia ficción( 2010s)?/);
    const comedy = catalogue.find(entry => entry.title === 'Risas 3');
    assert.ok(!/comedia/i.test(explain(model, featuresOf(comedy, context), comedy, context)), 'no presume lo que la baja');
  });
  await check('Platt queda monótono y recupera la escala', () => {
    const points = [...Array(200)].map((_, index) => { const z = (index - 100) / 25; return { z, y: (index * 7919) % 100 < 100 / (1 + Math.exp(-2 * z)) ? 1 : 0, w: 1 }; });
    const { a } = calibrate(points);
    assert.ok(a > 1 && a < 3.5, 'a = ' + a);
    assert.equal(calibrate([{ z: 1, y: 0, w: 1 }, { z: -1, y: 1, w: 1 }]).a, 0, 'nunca invierte el orden');
  });
  await check('Holy muestra un ranking numerado por probabilidad, con motivo y como máximo dos por franquicia', () => {
    const library = new Library(join(dir, 'rank.json'), () => NOW).useModel(new TasteModel({ file: join(dir, 'rank-model.json'), now: () => NOW }));
    Object.assign(library, history());
    const pool = [...catalogue, ...['Dragon Ball Z: Uno', 'Dragon Ball Movie 2', 'Dragon Ball: Tres'].map(name => title(name, ['Ciencia ficción', 'Acción']))];
    library.learnCatalogue(pool, 1); library.learnFacts({ people }, 1);
    const ranking = library.recommend(pool, 12);
    assert.deepEqual(ranking.map(item => item.rank), [...Array(ranking.length)].map((_, index) => index + 1));
    for (let index = 1; index < ranking.length; index++) assert.ok(ranking[index - 1].score >= ranking[index].score, 'ordenado por probabilidad');
    assert.match(ranking[0].reason, /^1\. \d+ % · /);
    assert.equal(ranking[0].title, 'Blade Runner 2049');
    assert.ok(ranking.filter(item => franchiseOf(item) === 'dragon ball').length <= 2);
    assert.ok(!ranking.some(item => ['Arrival', 'Matrix', 'Comedia tonta'].includes(item.title)), 'nada ya visto o rechazado');
    const card = library.match(catalogue.find(item => item.title === 'Interstellar'));
    assert.ok(card.percent >= 1 && card.percent <= 99 && card.probability > 0 && card.reason);
    assert.equal(library.match({ ...history().votes[1] }).percent, 99, 'lo ya calificado conserva su marca');
    const summary = library.summary();
    assert.equal(summary.model, 3);
    assert.ok(summary.learned.positives >= 3 && summary.learned.likes.length);
    assert.match(summary.scoreMeaning, /Probabilidad/);
  });
  await check('El ranking no repite un filme ya visto con otro nombre ni propone lo que no tiene géneros', () => {
    const library = new Library(join(dir, 'same.json'), () => NOW).useModel(new TasteModel({ persist: false, now: () => NOW }));
    Object.assign(library, history());
    library.votes.push({ key: url('Gladiator'), url: url('Gladiator'), title: 'Gladiator', kind: 'movie', genres: ['Acción', 'Drama'], year: '2000', vote: 2, at: NOW - DAY });
    const cast = item => (/^Gladia(dor|tor)$/.test(item.title) ? [{ name: 'Russell Crowe', role: 'cast', order: 0 }, { name: 'Ridley Scott', role: 'director', order: 0 }] : people(item));
    const pool = [...catalogue, title('Gladiador', ['Acción', 'Drama'], { year: '2000' }), title('Sin datos', [], { year: '2020' })];
    library.learnCatalogue(pool, 1); library.learnFacts({ people: cast }, 1);
    const titles = library.recommend(pool, 40).map(item => item.title);
    assert.ok(!titles.includes('Gladiador'), 'mismo año y director: ya calificado');
    assert.ok(!titles.includes('Sin datos'));
    assert.ok(titles.includes('Interstellar'));
  });
  await check('Sigue aprendiendo: lo saltado del ranking baja y un voto nuevo cambia el modelo al momento', () => {
    let now = NOW;
    const model = new TasteModel({ file: join(dir, 'learn-model.json'), now: () => now });
    const library = new Library(join(dir, 'learn.json'), () => now).useModel(model);
    Object.assign(library, history());
    library.learnCatalogue(catalogue, 1); library.learnFacts({ people }, 1);
    const first = library.recommend(catalogue, 6);
    const top = first[0], before = library.match(top).percent;
    for (let session = 0; session < 3; session++) { now += 31 * 60000; library.recommend(catalogue, 6); }
    // The owner picks the fourth one: the three above were passed over once more.
    library.start({ ...first[3], vote: 0 });
    assert.ok(model.exposures[Object.keys(model.exposures).find(key => key.startsWith(top.title.toLowerCase()))].above >= 1);
    const after = library.match(top).percent;
    assert.ok(after < before, `saltado: ${before} → ${after}`);
    const moon = catalogue.find(item => item.title === 'Drama 3');
    const old = library.match(moon).percent;
    library.vote(moon, 2);
    const fresh = library.match(catalogue.find(item => item.title === 'Drama 4')).percent;
    assert.ok(fresh > old, `un «me encanta» a un drama sube los dramas: ${old} → ${fresh}`);
  });
  await check('El modelo se guarda y sigue tras reiniciar, con lo que vio el ranking', () => {
    const file = join(dir, 'learn-model.json');
    assert.ok(existsSync(file));
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.ok(saved.model.weights && Object.keys(saved.exposures).length);
    assert.ok(!/https?:\/\/[^"]*token/i.test(JSON.stringify(saved)));
    const again = new TasteModel({ file, now: () => NOW });
    assert.ok(again.ready, 'listo antes de reentrenar');
    assert.ok(again.predict(catalogue[0], context).p > 0);
  });
  await check('La medición en el tiempo entrena solo con lo anterior al corte y compara con la afinidad anterior', () => {
    const data = history();
    // Later: two more science-fiction films watched and liked.
    data.entries.push(seen('Interstellar', ['Ciencia ficción', 'Drama'], { year: '2014', updatedAt: NOW + 2 * DAY }), seen('Moon', ['Ciencia ficción', 'Suspenso'], { year: '2009', updatedAt: NOW + 3 * DAY }));
    const result = evaluateCut(data, catalogue, NOW, { facts: { people }, now: NOW + 4 * DAY });
    assert.equal(result.heldOut.liked, 2);
    assert.ok(result.train.positives >= 3 && result.train.entries === 4, 'nada del futuro en el entrenamiento');
    assert.ok(result.model.aucCatalogue > 0.6 && result.model.aucCatalogue >= result.affinity.aucCatalogue - 0.05, 'auc ' + result.model.aucCatalogue);
    assert.ok(result.model['recall@20'] >= 0.5 && result.model.medianPlace <= result.candidates / 2, JSON.stringify(result.model));
    assert.ok(result.affinity && 'aucCatalogue' in result.affinity);
  });
  await check('En cada sección el ranking se numera otra vez (1, 2, 3…)', () => {
    const items = [{ title: 'a', rank: 4, match: 80, matchReason: 'Con X' }, { title: 'b', rank: 9, match: 60, matchReason: '' }];
    assert.deepEqual(renumber(items).map(item => [item.rank, item.reason]), [[1, '1. 80 % · Con X'], [2, '2. 60 %']]);
  });
  await check('Sin modelo (pruebas, primera vez) la afinidad anterior sigue respondiendo', () => {
    const library = new Library(join(dir, 'plain.json'), () => NOW);
    assert.equal(library.model, null);
    Object.assign(library, history());
    library.learnCatalogue(catalogue, 1);
    assert.equal(library.match(catalogue[0]).probability, undefined);
    assert.ok(library.match(catalogue[0]).percent > 0);
    assert.ok(SETTINGS.minPositives >= 3);
  });
  console.log(`test-holy-model: ${passed} pruebas correctas`);
} finally { rmSync(dir, { recursive: true, force: true }); }
