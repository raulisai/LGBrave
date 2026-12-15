// One Pace (onepace.net): one show «One Pace», one season per arc, parts numbered across the story,
// each part in Spanish subtitles and/or Latin dub (English subtitles when it has no Spanish), played
// as pixeldrain MP4. Never swapped for a regular One Piece episode with the same number.
// Saved page shapes, no TV and no Internet (2026-12-08).
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Catalog } from './holy/catalog.mjs';
import { onepace, parseArcs, pixeldrainId, partURL, SHOW, forgetOnePace } from './holy/onepace.mjs';
import { CONNECTORS } from './holy/connectors.mjs';
import { SiteRegistry } from './holy/site-registry.mjs';

const directory = mkdtempSync(join(tmpdir(), 'holy-onepace-'));
let passed = 0;
const check = async (name, fn) => { try { forgetOnePace(); await fn(); passed++; } catch (error) { console.error('✗ ' + name); throw error; } };

const U = '$undefined';
const group = (sub, dub, slug, cut = U) => ({ sub_type: U, sub, dub_type: U, dub, cut, items: [1080].map(resolution => ({ href: `/go/${slug}?res=${resolution}`, resolution })) });
const part = (slug, number, title, groups) => ({ slug, part: number, special: false, title, titleRepeatsArc: false, description: 'Resumen de ' + title, duration: '20 min',
  stills: [{ src: `/_next/static/media/${slug}.jpg`, width: 1920, height: 1080 }], fileGroups: groups });
const arc = (slug, title, parts) => ({ slug, title, description: 'Arco ' + title, special: false, backdrops: [{ src: `/_next/static/media/${slug}-backdrop.jpg` }], covers: [],
  playlistGroups: [group('es-419', 'ja', slug)], downloads: [], unreleasedParts: [], parts });
const ARCS = [
  arc('romance-dawn', 'Romance Dawn', [
    part('romance-dawn-01', 1, 'El amanecer de la aventura', [group('es-419', 'ja', 'romance-dawn-01'), group(U, 'es-419', 'romance-dawn-01')]),
    part('romance-dawn-02', 2, 'Sombrero de Paja', [group('es-419', 'ja', 'romance-dawn-02')])
  ]),
  arc('long-ring-long-land', 'Long Ring Long Land', [part('long-ring-long-land-01', 1, 'Davy Back Fight', [])]),
  arc('wano', 'País de Wa', Array.from({ length: 63 }, (_, index) => part(`wano-${String(index + 1).padStart(2, '0')}`, index + 1, 'Wano ' + (index + 1), [group('es-419', 'ja', 'wano')]))),
  arc('warship-island', 'Isla Gunkan 01', [part('warship-island-01', 1, 'Warship Island 01', [group('es-419', 'ja', 'warship-island-01'), group('es-419', 'ja', 'warship-island-01', 'extended')])])
];
// Next.js sends its data as `self.__next_f.push([1,"<id>:<json>\n"])` chunks, split anywhere.
const flight = '1:"$Sreact.fragment"\n5:' + JSON.stringify(['$', 'div', null, { children: [{ arcs: ARCS }] }]) + '\n';
const half = Math.floor(flight.length / 2);
const WATCH_HTML = '<html><body>' + [flight.slice(0, half), flight.slice(half)].map(chunk => `<script>self.__next_f.push([1,${JSON.stringify(chunk)}])</script>`).join('') + '</body></html>';
const pixeldrainPage = (id, name, mime = 'video/mp4') => `<html><script>window.viewer_data = ${JSON.stringify({ type: 'file', api_response: { id, name, mime_type: mime, size: 1 } })};
window.user_authenticated = false;</script></html>`;
const FILES = {
  'romance-dawn-01?lang=es-419&type=sub': ['jjAv2tAf', '[One Pace][1] Romance Dawn 01 [1080p][Es-419 Sub].mp4'],
  'romance-dawn-01?lang=es-419&type=dub': ['ytYtnpGd', '[One Pace][1] Romance Dawn 01 [1080p][Es-419 Dub].mp4'],
  'romance-dawn-02?lang=es-419&type=sub': ['abcDEF12', '[One Pace][2] Romance Dawn 02 [1080p][Es-419 Sub].mp4'],
  'long-ring-long-land-01?lang=en&type=sub': ['cKRKwjy4', '[One Pace][304] Long Ring Long Land 01 [720p][En Sub].mp4']
};
function fakeFetch(seen = []) {
  return async url => {
    seen.push(url);
    if (url === 'https://onepace.net/es-419/watch') return WATCH_HTML;
    const match = /^https:\/\/onepace\.net\/go\/([a-z0-9-]+\?lang=[a-z0-9-]+&type=(?:sub|dub))&res=(\d+)$/.exec(url);
    if (match && FILES[match[1]] && (match[2] === '1080') !== match[1].startsWith('long-ring')) return pixeldrainPage(...FILES[match[1]]);
    if (match) return '<html>One Pace</html>';
    throw Error(new URL(url).hostname + ' respondió 404');
  };
}
const catalogWith = (fetch, connectors = [onepace]) => new Catalog({ file: join(directory, 'c' + Math.random() + '.json'), detailsFile: join(directory, 'd.json'), connectors, fetch, knownLists: null, credits: null, names: null, probe: null });

await check('El arco y sus partes se leen de los datos de la página, en orden y con sus idiomas', async () => {
  const arcs = parseArcs(WATCH_HTML);
  assert.deepEqual(arcs.map(entry => [entry.slug, entry.parts.length]), [['romance-dawn', 2], ['long-ring-long-land', 1], ['wano', 63], ['warship-island', 1]]);
  assert.deepEqual(arcs[0].parts.map(entry => [entry.number, entry.sub, entry.dub]), [[1, true, true], [2, true, false]]);
  assert.equal(arcs[1].parts[0].sub || arcs[1].parts[0].dub, false);
  assert.equal(arcs[2].parts[0].number, 4, 'numbered across the story');
  assert.equal(arcs[0].parts[0].still, 'https://onepace.net/_next/static/media/romance-dawn-01.jpg');
  assert.deepEqual(parseArcs('<html>nada</html>'), []);
});

await check('El catálogo muestra una sola serie «One Pace» y la búsqueda de One Piece la encuentra', async () => {
  assert.ok(CONNECTORS.some(connector => connector.id === 'onepace'), 'listed among the sites');
  const catalog = catalogWith(fakeFetch());
  const { items } = await catalog.readSite(onepace);
  assert.equal(items.length, 1);
  assert.deepEqual([items[0].title, items[0].isShow, items[0].show, items[0].kind], ['One Pace', true, SHOW, 'anime']);
  assert.match(items[0].subtitle, /4 arcos, 67 partes/);
  for (const query of ['one piece', 'One Pace', 'luffy', 'anime sin relleno']) assert.deepEqual((await catalog.search('onepace', query)).map(item => item.title), ['One Pace'], query);
  assert.deepEqual(await catalog.search('onepace', 'naruto'), []);
});

await check('Cada arco es una temporada; Wano se parte en dos bloques con sus propios números', async () => {
  const catalog = catalogWith(fakeFetch());
  const seasons = await catalog.episodes('onepace', SHOW);
  assert.deepEqual(seasons.map(season => [season.title, season.episodes.length]), [
    ['Romance Dawn', 2], ['Long Ring Long Land · subtítulos en inglés', 1], ['País de Wa · partes 1–32', 32], ['País de Wa · partes 33–63', 31], ['Isla Gunkan 01', 1]]);
  const [first] = seasons[0].episodes;
  assert.deepEqual(first, { url: 'https://onepace.net/go/romance-dawn-01', episode: 1, label: 'Romance Dawn 01 · El amanecer de la aventura', still: 'https://onepace.net/_next/static/media/romance-dawn-01.jpg', overview: 'Resumen de El amanecer de la aventura' });
  assert.equal(seasons[1].episodes[0].label, 'Long Ring Long Land (subtítulos en inglés)');
  assert.equal(seasons[4].episodes[0].label, 'Isla Gunkan 01', 'a single-part arc is just its name');
});

await check('Las versiones son subtítulos en español y latino; sin español, subtítulos en inglés; siempre el MP4 de pixeldrain', async () => {
  const seen = [], catalog = catalogWith(fakeFetch(seen));
  const item = { source: 'onepace', kind: 'anime', title: 'One Pace', show: SHOW, url: partURL('romance-dawn-01'), episode: 1 };
  const dub = await catalog.resolve(item, { kind: 'dub' });
  assert.equal(dub.url, 'https://pixeldrain.net/api/file/ytYtnpGd');
  assert.deepEqual(dub.alternatives, [], 'never pixeldrain’s own page (adverts)');
  assert.deepEqual(dub.versions.map(version => [version.label, version.kind]), [['Japonés · subtítulos en español', 'sub'], ['Español latino', 'dub']]);
  assert.equal(dub.matched, true);
  assert.equal((await catalog.resolve(item, { kind: 'sub' })).url, 'https://pixeldrain.net/api/file/jjAv2tAf');
  const english = await catalog.resolve({ ...item, url: partURL('long-ring-long-land-01'), episode: 3 });
  assert.equal(english.url, 'https://pixeldrain.net/api/file/cKRKwjy4', '720p when there is no 1080p');
  assert.equal(english.versionKind, 'sub');
  assert.ok(seen.includes('https://onepace.net/go/long-ring-long-land-01?lang=en&type=sub&res=720'));
  assert.equal(seen.filter(url => url === 'https://onepace.net/es-419/watch').length, 1, 'the 5 MB page is read once');
  await assert.rejects(onepace.versions({ url: 'https://onepace.net/go/../x' }, fakeFetch()), /no válida/);
});

await check('Solo se acepta un MP4 de pixeldrain', () => {
  assert.equal(pixeldrainId(pixeldrainPage('jjAv2tAf', 'a.mp4')), 'jjAv2tAf');
  assert.equal(pixeldrainId(pixeldrainPage('pvaKFA9b', 'a.mkv', 'video/x-matroska')), '');
  assert.equal(pixeldrainId(pixeldrainPage('bad/../id', 'a.mp4')), '');
  assert.equal(pixeldrainId('<html>One Pace</html>'), '');
});

await check('Nunca se cambia por un capítulo normal de One Piece; «Siguiente» pasa al arco que sigue', async () => {
  const searched = [];
  const jkanime = { id: 'jkanime', name: 'JKAnime', site: 'https://jkanime.net/', episodeURL: (show, n) => show + n + '/',
    search: async query => { searched.push(query); return [{ source: 'jkanime', kind: 'anime', title: 'One Pace', url: 'https://jkanime.net/one-piece/', show: 'https://jkanime.net/one-piece/', isShow: true }]; } };
  const catalog = catalogWith(fakeFetch(), [onepace, jkanime]);
  catalog.items = [{ source: 'jkanime', kind: 'anime', title: 'One Pace', url: 'https://jkanime.net/one-piece/2/', show: 'https://jkanime.net/one-piece/', episode: 2 }];
  const item = { source: 'onepace', kind: 'anime', title: 'One Pace', show: SHOW, url: partURL('romance-dawn-02'), episode: 2 };
  assert.deepEqual(await catalog.elsewhere(item), []);
  assert.deepEqual(await catalog.elsewhere(item, new Set(), { only: 'jkanime', kind: 'anime' }), []);
  assert.deepEqual(searched, []);
  assert.equal((await catalog.next(item)).url, partURL('long-ring-long-land-01'));
  assert.equal((await catalog.previous({ ...item, url: partURL('long-ring-long-land-01'), episode: 3 })).url, partURL('romance-dawn-02'));
  // A part saved under an older running number still continues from its own place in the list.
  assert.equal((await catalog.next({ ...item, episode: 40 })).url, partURL('long-ring-long-land-01'));
});

await check('Con «Español latino» elegido, una parte sin doblaje abre la versión que tiene', async () => {
  const catalog = catalogWith(fakeFetch());
  catalog.preference = async () => null;
  const item = { source: 'onepace', kind: 'anime', title: 'One Pace', show: SHOW, url: partURL('romance-dawn-02'), episode: 2 };
  const found = await catalog.resolvePlayable(item, { kind: 'dub' });
  assert.equal(found.target.url, 'https://pixeldrain.net/api/file/abcDEF12');
  assert.equal(found.target.matched, false);
  assert.equal(found.item.source, 'onepace');
});

await check('Una web agregada en «Webs de Holy» deja de estar «por integrar» cuando ya tiene lector', async () => {
  const sites = new SiteRegistry(join(directory, 'sites.json')).attach(CONNECTORS);
  sites.added = [{ url: 'https://onepace.net/', name: 'onepace.net', at: '2026-12-08T11:28:48.974Z' }, { url: 'https://otro.example/', name: 'otro', at: '2026-12-08T11:30:00.000Z' }];
  assert.deepEqual(sites.pending().filter(entry => !entry.known).map(entry => entry.url), ['https://otro.example/']);
  assert.throws(() => sites.add('https://www.onepace.net/'), /ya está integrado/);
});

await check('Un 403 pasajero de onepace.net se vuelve a pedir; un 404 no (09/12, «Siguiente» falló con 403)', async () => {
  const waits = onepace.retryWaits;
  onepace.retryWaits = [1, 1];
  try {
    const base = fakeFetch(), seen = [];
    let refusals = 2;
    const flaky = async (url, options) => {
      seen.push(url);
      if (/\/go\/romance-dawn-02\?/.test(url) && refusals-- > 0) throw Error('onepace.net respondió 403');
      return base(url, options);
    };
    const catalog = catalogWith(flaky);
    const target = await catalog.resolve({ source: 'onepace', kind: 'anime', title: 'One Pace', show: SHOW, url: partURL('romance-dawn-02'), episode: 2 });
    assert.equal(target.url, 'https://pixeldrain.net/api/file/abcDEF12');
    assert.equal(seen.filter(url => url.includes('romance-dawn-02?lang=es-419&type=sub&res=1080')).length, 3, 'two refusals, then the answer');
    // The 5 MB page itself is asked again too.
    forgetOnePace();
    let pageRefusals = 1;
    const pageFlaky = async (url, options) => { if (url === 'https://onepace.net/es-419/watch' && pageRefusals-- > 0) throw Error('onepace.net respondió 429'); return base(url, options); };
    assert.equal((await catalogWith(pageFlaky).episodes('onepace', SHOW)).length > 0, true);
    // A refusal that lasts gives up after the waits; a missing page at once.
    forgetOnePace();
    let calls = 0;
    const gone = async url => { calls++; throw Error(new URL(url).hostname + ' respondió 404'); };
    await assert.rejects(onepace.versions({ url: partURL('romance-dawn-01') }, gone), /404/);
    assert.equal(calls, 1, 'a 404 is not retried');
  } finally { onepace.retryWaits = waits; }
});

console.log(`One Pace: ${passed} pruebas correctas.`);
