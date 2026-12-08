// YouTube in Holy's search: only whole films and episodes, in Spanish, of the title searched,
// best first; how they play on the TV and on the web page. No TV, no Internet.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { youtube, parseSearch, cleanTitle, seconds, embedURL, watchURL, episodeNames, continuation, playlistResults, embedStatus } from './holy/youtube.mjs';
import { HolyBridge } from './holy/holy-bridge.mjs';
import { Catalog } from './holy/catalog.mjs';
import { Library } from './holy/library.mjs';
import { startServer, IMAGE_HOSTS } from './holy/server.mjs';
import { CONNECTORS } from './holy/connectors.mjs';

const directory = mkdtempSync(join(tmpdir(), 'holy-youtube-'));
const checks = [];
const check = async (name, fn) => { await fn(); checks.push(name); };
// A results page shaped like YouTube's (2026-11-03): ytInitialData with videoRenderer entries.
const video = (id, title, length, { channel = 'Canal', verified = false, badges = [], views = '1,000 vistas' } = {}) => ({ videoRenderer: {
  videoId: id, title: { runs: [{ text: title }] }, lengthText: { simpleText: length }, ownerText: { runs: [{ text: channel }] },
  ownerBadges: verified ? [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_VERIFIED' } }] : [],
  badges: badges.map(label => ({ metadataBadgeRenderer: { label } })), viewCountText: { simpleText: views } } });
const page = videos => `<html><script>var ytInitialData = ${JSON.stringify({ contents: { twoColumnSearchResultsRenderer: { primaryContents: { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: videos } }] } } } } })};</script></html>`;
const results = page([
  video('aaaaaaaaaa1', 'SHREK 1 🧅💚 | Película Completa en Español Latino | Una Aventura Inolvidable', '1:22:23', { views: '5,385,454 vistas' }),
  video('aaaaaaaaaa2', 'Shrek 2 (2004) | Película Completa en Español Latino 4K', '1:33:00', { channel: 'Estudio Oficial', verified: true, badges: ['4K'], views: '20,000 vistas' }),
  video('aaaaaaaaaa3', 'Shrek | Escena del pantano | Español Latino', '3:10'),
  video('aaaaaaaaaa4', 'Shrek (2001) Review and Facts | Película en Español', '1:45:34'),
  video('aaaaaaaaaa5', 'SHREK 3 PELICULA COMPLETA EN ESPAÑOL (Película del Juego)', '1:32:44'),
  video('aaaaaaaaaa6', 'Shrek Full Movie HD', '1:30:00'),
  video('aaaaaaaaaa7', 'Monster Inc película completa en español latino', '1:32:16'),
  video('aaaaaaaaaa8', 'Shrek película completa en español latino', '1:31:00', { badges: ['Solo para miembros'] }),
  video('aaaaaaaaaa1', 'SHREK 1 🧅💚 | Película Completa en Español Latino | Una Aventura Inolvidable', '1:22:23'),
  video('aaaaaaaaaa9', 'Shrek CAM película completa español', '1:30:00'),
  video('aaaaaaaaab1', 'Shrek: La serie | Temporada 2 Episodio 5 | Episodio completo en Español Latino', '24:10', { verified: true })
]);

try {
  await check('Duración: «1:36:32» y «24:10» en segundos; vacío es 0', () => {
    assert.deepEqual([seconds('1:36:32'), seconds('24:10'), seconds(''), seconds('EN VIVO')], [5792, 1450, 0, 0]);
  });

  await check('Título limpio: el nombre de la película, sin «Película completa en Español Latino» ni emojis', () => {
    assert.equal(cleanTitle('TE ENSEÑARÉ A SOÑAR | Película completa en Español Latino | Películas de amor'), 'Te Enseñaré A Soñar');
    assert.equal(cleanTitle('Hansel y Gretel Cazadores de brujas Pelicula Completa Español Latino 4k-Hansel and Gretel'), 'Hansel y Gretel Cazadores de brujas');
    assert.equal(cleanTitle('Lone Survivor | Mark Wahlberg | Película Completa en Español Latino | Acción'), 'Lone Survivor');
    assert.equal(cleanTitle('SHREK 1 🧅💚 | Película Completa en Español Latino'), 'Shrek 1');
  });

  await check('Solo completas en español del título buscado: fuera cortos, reseñas, juegos, sin español, otro título, miembros y CAM', () => {
    const items = parseSearch(results, 'shrek');
    assert.deepEqual(items.map(item => item.url.slice(-11)).sort(), ['aaaaaaaaaa1', 'aaaaaaaaaa2', 'aaaaaaaaab1']);
  });

  await check('Primero canal verificado y 4K/HD; cada vídeo una vez; datos de la tarjeta', () => {
    const items = parseSearch(results, 'shrek');
    assert.equal(items[0].url, watchURL('aaaaaaaaaa2'));
    const film = items.find(item => item.url.endsWith('aaaaaaaaaa2'));
    assert.deepEqual([film.source, film.kind, film.title, film.year, film.language, film.badge, film.verified], ['youtube', 'movie', 'Shrek 2', '2004', 'Latino', '4K', true]);
    assert.equal(film.subtitle, 'Estudio Oficial · 1 h 33 min');
    assert.equal(film.poster, 'https://i.ytimg.com/vi/aaaaaaaaaa2/hqdefault.jpg');
    assert.ok(IMAGE_HOSTS.test(new URL(film.poster).hostname), 'el servidor sirve sus miniaturas');
  });

  await check('Un episodio completo es serie, con su número', () => {
    const episode = parseSearch(results, 'shrek').find(item => item.kind === 'series');
    assert.deepEqual([episode.episode, episode.subtitle], [5, 'Capítulo 5 · Canal · 24 min']);
  });

  await check('Sin palabras de título («película completa en español»): cualquier película completa en español', () => {
    const items = parseSearch(results, 'película completa en español latino');
    assert.ok(items.some(item => item.url.endsWith('aaaaaaaaaa7')), 'Monster Inc entra cuando no se pidió Shrek');
  });

  await check('La búsqueda pide a YouTube «completa» y vídeos de más de 20 minutos', () => {
    const url = new URL(youtube.searchURL('shrek'));
    assert.deepEqual([url.searchParams.get('search_query'), url.searchParams.get('sp')], ['shrek completa', 'EgIYAg==']);
    assert.equal(new URL(youtube.searchURL('serie completa')).searchParams.get('search_query'), 'serie completa');
  });

  await check('Una página que no es de resultados avisa en vez de devolver nada', async () => {
    await assert.rejects(youtube.search('shrek', async () => '<html>consent</html>'), /YouTube/);
  });

  await check('Resolver: reproductor oficial compartido por TV y web; página si el canal no permite incrustar', async () => {
    const asked = [];
    const target = await youtube.resolve({ url: watchURL('aaaaaaaaaa2') }, async url => { asked.push(url); return '{"type":"video","title":"Shrek 2"}'; });
    assert.deepEqual(target, { url: watchURL('aaaaaaaaaa2'), embed: embedURL('aaaaaaaaaa2') });
    assert.match(asked[0], /^https:\/\/www\.youtube\.com\/oembed\?/);
    const closed = await youtube.resolve({ url: watchURL('aaaaaaaaaa2') }, async () => { throw Error('www.youtube.com respondió 401'); });
    assert.equal(closed.embed, '');
    await assert.rejects(youtube.resolve({ url: watchURL('aaaaaaaaaa2') }, async () => { throw Error('www.youtube.com respondió 404'); }), /ya no está disponible/);
    await assert.rejects(youtube.resolve({ url: 'https://www.youtube.com/watch?v=bad' }, async () => '{}'), /no válida/);
    // A page that is not YouTube's answer never becomes a player; a network failure says so.
    await assert.rejects(youtube.resolve({ url: watchURL('aaaaaaaaaa2') }, async () => '<html>cambió</html>'), /no confirmó/);
    await assert.rejects(youtube.resolve({ url: watchURL('aaaaaaaaaa2') }, async () => { throw Error('timeout'); }), /timeout/);
  });

  // Real embed pages seen 2026-11-17 (shortened): the status is in previewPlayabilityStatus.
  const embedPage = (status, reason = '') => '<script>var ytcfg={"PLAYER_VARS":{"embedded_player_response":"{\\"previewPlayabilityStatus\\":{\\"status\\":\\"' + status + '\\"' + (reason ? ',\\"reason\\":\\"' + reason + '\\"' : ',\\"playableInEmbed\\":true') + '}}"}}</script>';
  await check('Reproductor incrustado: restricción de edad da un aviso claro; bloqueo de incrustación usa la página; OK se queda', async () => {
    assert.deepEqual(embedStatus(embedPage('OK')), { status: 'OK', reason: '', age: false });
    assert.deepEqual(embedStatus(embedPage('UNPLAYABLE', 'Lamentablemente, este contenido tiene restricci\\u00f3n de edad.')), { status: 'UNPLAYABLE', reason: 'Lamentablemente, este contenido tiene restricción de edad.', age: true });
    assert.equal(embedStatus('<html>sin datos</html>'), null);
    const answer = page => async (url, options = {}) => (url.includes('/oembed') ? '{"type":"video"}' : (assert.equal(options.referrer, 'http://localhost:43190/', 'referrer con nombre de host, como la TV'), page));
    assert.equal((await youtube.resolve({ url: watchURL('aaaaaaaaaa2') }, answer(embedPage('OK')))).embed, embedURL('aaaaaaaaaa2'));
    assert.equal((await youtube.resolve({ url: watchURL('aaaaaaaaaa2') }, answer(embedPage('UNPLAYABLE', 'Este video no est\\u00e1 disponible.')))).embed, '');
    await assert.rejects(youtube.resolve({ url: watchURL('aaaaaaaaaa2') }, answer(embedPage('UNPLAYABLE', 'restricci\\u00f3n de edad'))), /restricción de edad/);
    // A failed or unreadable embed page never blocks a confirmed video.
    assert.equal((await youtube.resolve({ url: watchURL('aaaaaaaaaa2') }, async url => (url.includes('/oembed') ? '{"type":"video"}' : '<html></html>'))).embed, embedURL('aaaaaaaaaa2'));
  });
  await check('Búsqueda: una película con restricción de edad no aparece; si su ficha no responde, se queda', async () => {
    const results = page([video('ageblock001', 'El chico nuevo', '1:25:00'), video('goodfilm001', 'El chico nuevo película completa', '1:28:33')]);
    const items = await youtube.search('el chico nuevo', async url => (url.includes('/embed/ageblock001') ? embedPage('UNPLAYABLE', 'restricci\\u00f3n de edad') : url.includes('/embed/') ? embedPage('OK') : results));
    assert.deepEqual(items.map(item => item.url.slice(-11)), ['goodfilm001']);
    const kept = await youtube.search('el chico nuevo', async url => { if (url.includes('/embed/')) throw Error('timeout'); return results; });
    assert.equal(kept.length, 2);
  });

  await check('Catálogo: YouTube es solo búsqueda; no se lee como sitio ni marca error al refrescar', async () => {
    assert.ok(CONNECTORS.some(connector => connector.id === 'youtube'));
    const site = { id: 'x', name: 'X', site: 'https://x.example/', parseHome: () => [{ source: 'x', kind: 'movie', title: 'Una', url: 'https://x.example/una' }], parseDetail: () => ({}) };
    const catalog = new Catalog({ file: join(directory, 'c.json'), detailsFile: join(directory, 'd.json'), knownLists: null, connectors: [site, youtube],
      fetch: async url => (url.includes('youtube.com/results') ? results : '<html></html>') });
    await catalog.run();
    const sources = catalog.sources();
    assert.deepEqual(sources.find(source => source.id === 'youtube'), { id: 'youtube', name: 'YouTube · completas', count: 0, error: '', search: true, versions: false, health: null });
    assert.deepEqual(catalog.items.map(item => item.source), ['x']);
    const found = await catalog.search('youtube', 'shrek');
    assert.equal(found.length, 3);
    catalog.stop();
  });

  await check('Servidor: la web recibe el reproductor incrustable, o una pestaña si el canal no deja incrustar', async () => {
    let embeddable = true;
    const site = { ...youtube, async resolve(entry) { return { url: entry.url, embed: embeddable ? embedURL('aaaaaaaaaa2') : '' }; } };
    const library = new Library(join(directory, 'lib.json'));
    const catalog = new Catalog({ file: join(directory, 's.json'), detailsFile: join(directory, 'sd.json'), knownLists: null, connectors: [site], fetch: async () => '' });
    const server = startServer({ resolveHost: async () => ['93.184.216.34'], catalog, library, port: 0, log: () => {}, imageDir: join(directory, 'img'), root: directory, webRoot: join(directory, 'none') });
    await new Promise(resolve => (server.listening ? resolve() : server.once('listening', resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const play = () => fetch(base + '/holy-api/resolve', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ item: { source: 'youtube', url: watchURL('aaaaaaaaaa2'), kind: 'movie', title: 'Shrek 2' } }) }).then(response => response.json());
    try {
      const inPage = await play();
      assert.deepEqual([inPage.ok, inPage.url, inPage.needsReferrer, inPage.site], [true, embedURL('aaaaaaaaaa2'), false, 'YouTube · completas']);
      embeddable = false; catalog.forgetPlayer(watchURL('aaaaaaaaaa2'));
      const tab = await play();
      assert.deepEqual([tab.url, tab.needsReferrer], [watchURL('aaaaaaaaaa2'), true]);
    } finally { server.close(); catalog.stop(); }
  });
  await check('Series de canales (RCN, Super Campeones): «Capítulo 3» basta como español; se agrupan en una serie', () => {
    const owner = path => ({ ownerText: { runs: [{ text: path === '/@canalrcn' ? 'Canal RCN' : 'Otro', navigationEndpoint: { browseEndpoint: { canonicalBaseUrl: path } } }] } });
    const episode = (id, title, path = '/@canalrcn') => ({ videoRenderer: { ...video(id, title, '45:20').videoRenderer, ...owner(path) } });
    const found = parseSearch(page([
      episode('rcnrcnrcn01', 'Alfredo Ferro y Mercedes Ramos inician una relación | Dr. Mata | Capítulo 1'),
      episode('rcnrcnrcn02', 'Mercedes Ramos busca respuestas | Capítulo 3 | Dr. Mata'),
      episode('otrootro001', 'Matallana escapa | Capítulo 4 | Dr. Mata', '/@otro'),
      episode('rcnrcnrcn03', 'Dr. Mata: el abogado psicópata colombiano')
    ]), 'dr mata');
    assert.deepEqual(found.map(item => [item.title, !!item.isShow, item.kind]), [['Dr. Mata', true, 'series'], ['Dr. Mata', false, 'series']]);
    assert.equal(found[0].show, 'https://www.youtube.com/@canalrcn/search?query=Dr.%20Mata');
    assert.deepEqual(episodeNames('Nosotros los guapos | Capítulo 3 | Distrito Comedia', 'Distrito Comedia'), { series: 'Nosotros los guapos', episode: '' });
    assert.deepEqual(episodeNames('Momento de tensión | Capítulo 53 Completo en Español Latino | Super Campeones'), { series: 'Super Campeones', episode: 'Momento de tensión' });
    assert.equal(parseSearch(page([video('scscscscs01', 'Super Campeones   Cap 61 Latino', '24:24')]), 'supercampeones')[0]?.title, 'Super Campeones');
  });

  await check('Capítulos de una serie de canal: búsqueda del canal, páginas siguientes y, si faltan, sus vídeos (formato nuevo)', async () => {
    const lockup = (id, title, length) => ({ lockupViewModel: { contentType: 'LOCKUP_CONTENT_TYPE_VIDEO', contentId: id, metadata: { lockupMetadataViewModel: { title: { content: title } } },
      contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: length } }] } }] } } } });
    const cap = n => lockup(('cap' + n).padEnd(11, 'x'), `El partido ${n} | Capítulo ${n} Completo en Español Latino | Super Campeones`, '21:10');
    const channel = { channelMetadataRenderer: { title: 'Super Campeones | Oficial', vanityChannelUrl: 'http://www.youtube.com/@supercampeones_oficial' } };
    const tagged = (items, token) => `<script>var ytInitialData = ${JSON.stringify({ metadata: channel, contents: [...items, ...(token ? [{ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token } } } }] : [])] })};</script>"INNERTUBE_CLIENT_VERSION":"2.1"`;
    const asked = [];
    const seasons = await youtube.episodes('https://www.youtube.com/@supercampeones_oficial/search?query=Super%20Campeones', async (url, options) => {
      asked.push(url.replace('https://www.youtube.com/', ''));
      if (url.includes('/search?')) return tagged([cap(3), cap(1), lockup('clipclipcl1', 'La trampa del fuera de lugar | Super Campeones', '5:13')], 'next-search');
      if (url.endsWith('/videos')) return tagged([cap(2), cap(5)], 'next-videos');
      const token = JSON.parse(options.body).continuation;
      return JSON.stringify({ items: token === 'next-search' ? [cap(4)] : token === 'next-videos' ? [cap(6)] : [] });
    });
    assert.deepEqual(seasons[0].episodes.map(entry => entry.episode), [1, 2, 3, 4, 5, 6]);
    assert.equal(seasons[0].episodes[0].label, 'Capítulo 1 · El partido 1');
    assert.deepEqual(asked.filter(url => url.startsWith('youtubei')).length, 2);
  });

  await check('RCN real saneado: 147 vídeos, playlist paginada, capítulo 84 recuperado y dos 91 conservados', async () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/playback/youtube-rcn.json', import.meta.url)));
    const channel = fixture.channel, path = '/@canalrcn';
    const lockup = v => ({ lockupViewModel: { contentId:v.id, contentType:'LOCKUP_CONTENT_TYPE_VIDEO',
      contentImage:{thumbnailBadgeViewModel:{text:v.length}}, metadata:{lockupMetadataViewModel:{title:{content:v.title},
        metadata:{contentMetadataViewModel:{metadataRows:[{metadataParts:[{text:{content:v.channel,onTap:{innertubeCommand:{browseEndpoint:{canonicalBaseUrl:v.path}}}}}]}]}}}}} });
    const page = (videos, token, withChannel=false) => '<script>var ytInitialData = ' + JSON.stringify({metadata:withChannel?{channelMetadataRenderer:channel}:undefined,contents:[...videos.map(lockup),...(token?[{continuationItemRenderer:{continuationEndpoint:{commandMetadata:{webCommandMetadata:{apiUrl:'/youtubei/v1/browse'}},continuationCommand:{token}}}}]:[])]}) + ';</script>"INNERTUBE_CLIENT_VERSION":"2.test"';
    const listCard = (id, owner=path) => ({lockupViewModel:{contentId:id,contentType:'LOCKUP_CONTENT_TYPE_PLAYLIST',metadata:{lockupMetadataViewModel:{title:{content:'La hija del mariachi | Capítulos completos'},metadata:{contentMetadataViewModel:{metadataRows:[{metadataParts:[{text:{content:'Canal RCN',onTap:{innertubeCommand:{browseEndpoint:{canonicalBaseUrl:owner}}}}}]}]}}}}}});
    const lists = '<script>var ytInitialData = '+JSON.stringify({contents:[listCard('PLwrongchannel','/@otro'),listCard(fixture.playlist)]})+';</script>';
    assert.deepEqual(playlistResults(lists,'La hija del mariachi',{path}),[fixture.playlist]);
    const asked=[];
    const load = async (url,options) => {
      asked.push(url);
      if(url.includes('/@canalrcn/search?')) return page(fixture.channelVideos,null,true);
      if(url.includes('&sp=')) return lists;
      if(url.includes('/playlist?')) return page(fixture.playlistPages[0],'next-playlist');
      if(url.includes('/youtubei/')) { assert.equal(JSON.parse(options.body).continuation,'next-playlist');return JSON.stringify({contents:fixture.playlistPages[1].map(lockup)}); }
      if(new URL(url).searchParams.get('search_query')?.includes('84')) return page([{...fixture.gap84[0],id:'foreign0001',path:'/@otro'},...fixture.gap84]);
      return page([]);
    };
    const seasons = await youtube.episodes('https://www.youtube.com/@canalrcn/search?query=La%20Hija%20del%20Mariachi',load);
    const episodes=seasons.flatMap(s=>s.episodes);
    assert.equal(episodes.length,147);assert.equal(new Set(episodes.map(e=>e.url)).size,147);
    assert.equal(episodes.filter(e=>e.episode===91).length,2);
    assert.equal(episodes.find(e=>e.episode===84).url,watchURL('FuWzW6g0AQE'));
    assert.equal(episodes.at(-1).episode,147);
    assert.ok(!episodes.some(e=>e.url.includes('foreign')));
    assert.ok(asked.length<=6,'playlist y dos huecos, sin recorrer todo el canal');
    const grouped=parseSearch(page(fixture.channelVideos,null,true),'La hija del mariachi');
    assert.equal(grouped[0].title,'La Hija del Mariachi');assert.equal(grouped[0].isShow,true);
  });
  // Real titles seen on 2026-11-11 (Spanish-language films rarely say «en español»).
  const spanish = page([
    video('ccccccccc01', 'El CHICO NUEVO SUFRE ACOSO ESCOLAR PERO DESCUBRE UN GENIO QUE LE DA EL PODER DE UN DIOS', '1:25:00', { badges: ['4K'], views: '2,000,000 vistas' }),
    video('ccccccccc02', 'El chico nuevo', '1:28:33', { views: '9,000 vistas' }),
    video('ccccccccc03', 'Nosotros Los Pobres (1948, Español Latino AC3 2.0)', '2:04:10'),
    video('ccccccccc04', 'Nosotros los pobres película HD colorizado, Pedro Infante', '2:04:02'),
    video('ccccccccc05', 'RAMBO 4: Ele Só Queria Paz, Mas Uma Nova Missão o Faz Voltar à Guerra | Filme Completo Dublado', '1:31:20'),
    video('ccccccccc06', 'The Godfather Full Movie', '2:55:00'),
    video('ccccccccc07', 'Mi Pobre Angelito (1990) Película Completa en Español | Familiar de Comedia | Datos y Explicación', '1:45:20', { badges: ['4K'], views: '3,000,000 vistas' }),
    video('ccccccccc08', 'Mi pobre angelito película completa en español latino', '1:42:00'),
    video('ccccccccc09', 'Mi pobre angelito reseña y datos', '1:10:00'),
    video('ccccccccc10', 'Ranking - Los 135 episodios del Chavo animado - Del PEOR al MEJOR.', '2:56:00'),
    video('ccccccccc11', 'Serie rusa HD ★ EL CHICO NUEVO (1/8) ★ Subtítulos en ESPAÑOL y RUSO ★ RusAmor', '49:51'),
    video('ccccccccc12', 'El Santo vs las momias de Guanajuato', '1:19:36'),
    video('ccccccccc13', 'Mystery Show Episode 4 full episode', '45:00')
  ]);

  await check('Películas hechas en español entran aunque el título no diga «en español»; portugués e inglés no', () => {
    const ids = items => items.map(item => item.url.slice(-11));
    assert.deepEqual(ids(parseSearch(spanish, 'el chico nuevo')).filter(id => id !== 'ccccccccc11'), ['ccccccccc02', 'ccccccccc01']);
    assert.deepEqual(ids(parseSearch(spanish, 'nosotros los pobres')).sort(), ['ccccccccc03', 'ccccccccc04']);
    assert.deepEqual(ids(parseSearch(spanish, 'rambo')), []);
    assert.deepEqual(ids(parseSearch(spanish, 'godfather')), []);
    assert.deepEqual(ids(parseSearch(spanish, 'mystery show')), [], 'un capítulo con título en inglés no es español');
  });

  await check('El título buscado va primero aunque otro tenga más vistas y 4K', () => {
    const [first, second] = parseSearch(spanish, 'chico nuevo').filter(item => item.kind === 'movie');
    assert.deepEqual([first.url.slice(-11), first.title, second.url.slice(-11)], ['ccccccccc02', 'El chico nuevo', 'ccccccccc01']);
  });

  await check('«Película completa | Datos y explicación» de duración de película entra, después de las limpias; una reseña sola no', () => {
    const items = parseSearch(spanish, 'mi pobre angelito');
    assert.deepEqual(items.map(item => item.url.slice(-11)), ['ccccccccc08', 'ccccccccc07']);
    assert.deepEqual([items[1].title, items[1].year, items[1].commentary], ['Mi Pobre Angelito', '1990', true]);
  });

  await check('Rankings y recopilaciones no son películas; «(1/8)» es el capítulo 1; «contra» encuentra «vs»', () => {
    assert.deepEqual(parseSearch(spanish, 'chavo animado'), []);
    const episode = parseSearch(spanish, 'el chico nuevo').find(item => item.url.endsWith('ccccccccc11'));
    assert.deepEqual([episode.kind, episode.episode, episode.language], ['series', 1, 'Subtitulado']);
    assert.deepEqual(parseSearch(spanish, 'el santo contra las momias').map(item => item.title), ['El Santo vs las momias de Guanajuato']);
  });

  await check('Nombre limpio cuando el título empieza o acaba con relleno, citas, género o comentario', () => {
    assert.equal(cleanTitle('Mi Pobre Angelito (1990) Película Completa en Español | Familiar de Comedia | Datos y Explicación'), 'Mi Pobre Angelito');
    assert.equal(cleanTitle('Mi Pobre Angelito 2: Perdido en Nueva York (1992) Comedia completa en español | Datos y Explicación'), 'Mi Pobre Angelito 2: Perdido en Nueva York');
    assert.equal(cleanTitle('PELICULA COMPLETA DE CANTINFLAS POR MIS PISTOLAS'), 'Cantinflas Por Mis Pistolas');
    assert.equal(cleanTitle('Película "¡Así es mi tierra!" con Cantinflas y Mercedes Soler | Cine de Oro Mexicano'), '¡Así es mi tierra!');
    assert.equal(cleanTitle('la ley de herodes una pelicula mexicana'), 'la ley de herodes');
    assert.equal(cleanTitle('MI POBRE ANGELITO 3 COMEDIA FAMILIAR'), 'Mi Pobre Angelito 3');
    assert.equal(cleanTitle('Nosotros Los Pobres (1948, Español Latino AC3 2.0)'), 'Nosotros Los Pobres');
    assert.equal(cleanTitle('ESTRENO (RAMBO) MEJOR PELICULAS DE ACCION Pelicula Completa en Espanol Latino HD'), 'Rambo');
    assert.ok(cleanTitle('Película asombrosa! Revela todas las mentiras').startsWith('Película asombrosa!'), 'una frase que empieza con «Película» no se corta');
  });

  await check('La misma película subida muchas veces: quedan las tres mejores', () => {
    const copies = page(Array.from({ length: 5 }, (_, index) => video('dddddddd0' + index + 'x', 'La ley de Herodes película completa', '1:53:00')));
    assert.equal(parseSearch(copies, 'la ley de herodes').length, 3);
  });

  await check('Pocas películas en la primera página: se pide la siguiente con la continuación de YouTube; si ya hay muchas, no', async () => {
    const more = { onResponseReceivedCommands: [{ appendContinuationItemsAction: { continuationItems: [{ itemSectionRenderer: { contents: [video('eeeeeeeee01', 'El chico nuevo película completa en español', '1:30:00')] } }] } }] };
    const withNext = videos => page([...videos, { continuationItemRenderer: { continuationEndpoint: { commandMetadata: { webCommandMetadata: { apiUrl: '/youtubei/v1/search' } }, continuationCommand: { token: 'TOKEN' } } } }]) +
      '<script>ytcfg.set({"INNERTUBE_CLIENT_VERSION":"2.20261101.00.00"});</script>';
    const asked = [];
    const load = async (url, options = {}) => { asked.push([options.method || 'GET', url, options.body ? JSON.parse(options.body).continuation : '']); return options.method === 'POST' ? JSON.stringify(more) : withNext([video('ccccccccc02', 'El chico nuevo', '1:28:33')]); };
    const items = await youtube.search('el chico nuevo', load);
    assert.deepEqual(items.map(item => item.url.slice(-11)).sort(), ['ccccccccc02', 'eeeeeeeee01']);
    assert.deepEqual(asked.filter(([, url]) => !url.includes('/embed/')).map(([method, url, token]) => [method, new URL(url).pathname, token]), [['GET', '/results', ''], ['POST', '/youtubei/v1/search', 'TOKEN']]);
    const many = Array.from({ length: 14 }, (_, index) => video('fffffffff' + String(index).padStart(2, '0'), 'El chico nuevo parte ' + index + ' película completa', '1:30:00'));
    asked.length = 0;
    await youtube.search('el chico nuevo', async (url, options = {}) => { if (!url.includes('/embed/')) asked.push(options.method || 'GET'); return withNext(many); });
    assert.deepEqual(asked, ['GET']);
    // A slow or broken second page keeps the first.
    const kept = await youtube.search('el chico nuevo', async (url, options = {}) => { if (options.method === 'POST') throw Error('timeout'); return withNext([video('ccccccccc02', 'El chico nuevo', '1:28:33')]); });
    assert.deepEqual(kept.map(item => item.url.slice(-11)), ['ccccccccc02']);
  });

  await check('Continuaciones: API del control; token repetido no crea un bucle', async () => {
    assert.deepEqual(continuation({continuationEndpoint:{commandMetadata:{webCommandMetadata:{apiUrl:'/youtubei/v1/search'}},continuationCommand:{token:'next'}}}),{api:'search',token:'next'});
    const html='<script>var ytInitialData = '+JSON.stringify({contents:[video('repeat00001','Mi serie | Capítulo 1','40:00'),{continuationItemRenderer:{continuationEndpoint:{continuationCommand:{token:'same'}}}}]})+';</script>"INNERTUBE_CLIENT_VERSION":"2.test"';
    let posts=0;await youtube.episodes('https://www.youtube.com/@canal/search?query=Mi%20serie',async(url,options)=>{if(options){posts++;return JSON.stringify({continuationCommand:{token:'same'}});}return html;});
    assert.ok(posts<=2,'cada listado consume cada token una sola vez');
  });
  await check('TV: incrustado oficial directo con identidad propia; conserva minuto y fallback restringido', async () => {
    for(const [source,embed,expected] of [
      ['youtube',embedURL('aaaaaaaaaa2'),embedURL('aaaaaaaaaa2')],
      ['youtube','',watchURL('aaaaaaaaaa2')],
      ['youtube','https://www.youtube-nocookie.com.evil/embed/aaaaaaaaaa2?',watchURL('aaaaaaaaaa2')],
      ['cuevana',embedURL('aaaaaaaaaa2'),watchURL('aaaaaaaaaa2')]
    ]) {
      const calls=[],bridge=Object.create(HolyBridge.prototype);
      const session={item:{source,url:watchURL('aaaaaaaaaa2'),title:'Prueba'}};
      Object.assign(bridge,{session,apiBase:'http://192.168.1.65:43190',hostName:'djoker',library:{start(){},resumeAt:()=>927},cdp:{call:async(method,params)=>{calls.push({method,params});return {};}}});
      for(const method of ['recordPlayback','resetStallClocks','prepareDocument','beginNavigation','status'])bridge[method]=()=>{};
      await bridge.openTarget(session,{url:watchURL('aaaaaaaaaa2'),embed,referrer:'https://source.example/'});
      assert.equal(session.resumeAt,927);assert.equal(session.target,expected);
      assert.deepEqual(calls.find(c=>c.method==='Page.navigate').params,{url:expected,referrer:expected===embed?'http://djoker:43190/':'https://source.example/'});
      // YouTube refuses some restricted embeds for an IP referrer: the computer's name, else localhost.
      bridge.hostName='';assert.equal(bridge.youtubeReferrer(),'http://localhost:43190/');
      bridge.apiBase='http://mac.local:43190';assert.equal(bridge.youtubeReferrer(),'http://mac.local:43190/');
    }
  });
} finally { rmSync(directory, { recursive: true, force: true }); }
console.log(`${checks.length} comprobaciones de YouTube (películas y capítulos completos) correctas.`);
