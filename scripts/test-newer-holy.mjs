// An older computer must never put the TV back on an older Holy nor erase what a newer one saved.
// 11/11/2026: the Mac installed Holy 0.9.31 («Mi cola»); Windows 0.9.29 served its own screen after
// every video and rewrote the shared profile without the fields it did not know. No TV, no Internet.
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Catalog} from './holy/catalog.mjs';
import {Library} from './holy/library.mjs';
import {startServer} from './holy/server.mjs';
import {Preferences} from './preferences.mjs';
import {compareVersions, isNewer, cachedTVHome, pullTVHome, describeHome, TV_HOLY_DIR,createHomeSelection,builtHomeVersion} from './holy/home-version.mjs';
import {ProfileState, cleanProfile, wireLibrary} from '../desktop/shared/profile-state.mjs';
import {LibraryReplica, SyncProtocol, libraryHash, sign} from '../desktop/shared/sync-protocol.mjs';

const directory = mkdtempSync(join(tmpdir(), 'holy-newer-'));
let passed = 0;
const check = async (name, fn) => { try { await fn(); passed++; } catch (error) { console.error('✗ ' + name); throw error; } };
// A TV directory served over a fake SFTP (ssh2's callback API).
function fakeSFTP(files) {
  const read = [];
  const entries = path => {
    const prefix = path + '/', names = new Map();
    for (const name of Object.keys(files)) if (name.startsWith(prefix)) { const rest = name.slice(prefix.length), first = rest.split('/')[0]; names.set(first, rest.includes('/')); }
    return [...names].map(([filename, folder]) => ({filename, attrs: {size: folder ? 0 : String(files[prefix + filename]).length, isDirectory: () => folder}}));
  };
  return {read, readFile(path, done) { read.push(path); path in files ? done(null, Buffer.from(String(files[path]))) : done(Error('No such file')); }, readdir(path, done) { done(null, entries(path)); }};
}
const tvApp = (version, extra = {}) => ({
  [TV_HOLY_DIR + '/appinfo.json']: JSON.stringify({id: 'com.lgapp.holy', version}),
  [TV_HOLY_DIR + '/index.html']: '<!doctype html><title>Holy ' + version + '</title><script defer src="./assets/index-new.js"></script>',
  [TV_HOLY_DIR + '/assets/index-new.js']: 'console.log("Mi cola")',
  [TV_HOLY_DIR + '/icon.png']: 'png', ...extra});

try {
  await check('Una compilación/reinstalación actualiza la selección sin reiniciar ni creer package.json antes de compilar',async()=>{
    const local=join(directory,'dynamic-local'),cache=join(directory,'dynamic-cache');
    const build=version=>{mkdirSync(join(local,'assets'),{recursive:true});writeFileSync(join(local,'appinfo.json'),JSON.stringify({id:'com.lgapp.holy',version}));writeFileSync(join(local,'index.html'),'<script src="./assets/app.js"></script>');writeFileSync(join(local,'assets/app.js'),'compiled '+version);};
    build('0.9.32');const selection=createHomeSelection({localRoot:local,cacheDir:cache});assert.equal(selection.info().served,'0.9.32');
    writeFileSync(join(directory,'package.json'),JSON.stringify({version:'9.9.9'}));assert.equal(selection.info().local,'0.9.32');
    const result=await pullTVHome({sftp:fakeSFTP(tvApp('0.9.33')),dir:cache,local:selection.info().local});selection.observeTV(result.tv);
    assert.equal(selection.info().served,'0.9.33');assert.equal(selection.info().adopted,true);
    build('0.9.34');assert.equal(selection.info().local,'0.9.34');assert.equal(selection.info().served,'0.9.34');assert.equal(selection.root(),local);
    writeFileSync(join(local,'index.html'),'<script src="./assets/missing.js"></script>');assert.equal(builtHomeVersion(local),'');assert.equal(selection.info().served,'0.9.33','an incomplete build cannot replace a valid copy');
    writeFileSync(join(cache,'0.9.33','appinfo.json'),JSON.stringify({id:'com.lgapp.holy',version:'0.9.31'}));assert.equal(cachedTVHome(cache,''),null,'folder name alone is not a valid installed version');
  });
  await check('Versiones: 0.9.31 es más nueva que 0.9.29 y que 0.9.3; no se compara contra texto inválido', () => {
    assert.equal(compareVersions('0.9.31', '0.9.29'), 1);
    assert.equal(compareVersions('0.9.31', '0.9.3'), 1);
    assert.equal(compareVersions('0.9.29', '0.9.29'), 0);
    assert.equal(isNewer('0.9.31', '0.9.29'), true);
    assert.equal(isNewer('0.9.29', '0.9.31'), false);
    assert.equal(isNewer('0.9.31; rm -rf /', '0.9.29'), false);
  });

  await check('La TV con un Holy más nuevo: se copia su pantalla (solo lectura) y se usa en vez de la propia', async () => {
    const dir = join(directory, 'cache-a'), sftp = fakeSFTP(tvApp('0.9.31'));
    const result = await pullTVHome({sftp, dir, local: '0.9.29'});
    assert.deepEqual([result.tv, result.adopted], ['0.9.31', true]);
    assert.match(readFileSync(join(dir, '0.9.31', 'index.html'), 'utf8'), /Holy 0\.9\.31/);
    assert.equal(readFileSync(join(dir, '0.9.31', 'assets', 'index-new.js'), 'utf8'), 'console.log("Mi cola")');
    assert.deepEqual(cachedTVHome(dir, '0.9.29'), {version: '0.9.31', root: join(dir, '0.9.31')});
    // Once this computer has the same or a newer build, its own screen wins again.
    assert.equal(cachedTVHome(dir, '0.9.31'), null);
    assert.equal(cachedTVHome(dir, '0.9.32'), null);
    // A second connection reuses the copy: only appinfo.json is read.
    sftp.read.length = 0;
    assert.equal((await pullTVHome({sftp, dir, local: '0.9.29'})).cached, true);
    assert.deepEqual(sftp.read, [TV_HOLY_DIR + '/appinfo.json']);
    assert.match(describeHome({adopted: true, tv: '0.9.31', local: '0.9.29'}), /Holy 0\.9\.31.*\(0\.9\.29\).*Mi cola.*git pull/);
    assert.equal(describeHome({adopted: false, tv: '0.9.29', local: '0.9.29'}), '');
  });

  await check('La TV con la misma versión o una anterior: no se copia nada y sigue la pantalla de esta computadora', async () => {
    for (const version of ['0.9.29', '0.9.5']) {
      const dir = join(directory, 'cache-' + version), sftp = fakeSFTP(tvApp(version));
      assert.deepEqual(await pullTVHome({sftp, dir, local: '0.9.29'}), {tv: version, adopted: false});
      assert.equal(existsSync(dir), false);
      assert.deepEqual(sftp.read, [TV_HOLY_DIR + '/appinfo.json']);
    }
    // Another app, a broken appinfo or no access: nothing adopted.
    assert.equal((await pullTVHome({sftp: fakeSFTP({[TV_HOLY_DIR + '/appinfo.json']: JSON.stringify({id: 'com.other', version: '9.9.9'})}), dir: join(directory, 'x'), local: '0.9.29'})).adopted, false);
    assert.equal((await pullTVHome({sftp: fakeSFTP({[TV_HOLY_DIR + '/appinfo.json']: '{'}), dir: join(directory, 'x'), local: '0.9.29'})).reason, 'unreadable');
  });

  await check('Una copia fuera de límites o con nombres raros no deja carpetas a medias', async () => {
    const dir = join(directory, 'cache-big'), big = tvApp('0.9.40');
    for (let index = 0; index < 5; index++) big[TV_HOLY_DIR + '/assets/chunk-' + index + '.js'] = 'x'.repeat(50);
    await assert.rejects(pullTVHome({sftp: fakeSFTP(big), dir, local: '0.9.29', limits: {files: 4, bytes: 1e6, depth: 4}}), /excede/);
    assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], []);
    const odd = {...tvApp('0.9.41'), [TV_HOLY_DIR + '/a b;rm.js']: 'no'};
    const result = await pullTVHome({sftp: fakeSFTP(odd), dir: join(directory, 'cache-odd'), local: '0.9.29'});
    assert.equal(result.adopted, true);
    assert.equal(existsSync(join(result.root, 'a b;rm.js')), false);
  });

  await check('El servidor sirve en /holy/ la pantalla elegida en vivo y «Mi cola» ya es la ruta real', async () => {
    const own = join(directory, 'own'), tv = join(directory, 'tv');
    for (const [root, title] of [[own, 'propia'], [tv, 'de la TV']]) { mkdirSync(root, {recursive: true}); writeFileSync(join(root, 'index.html'), '<title>Holy ' + title + '</title>'); }
    let chosen = own;
    const library = new Library(join(directory, 'server-lib.json'));
    const catalog = new Catalog({file: join(directory, 'c.json'), detailsFile: join(directory, 'd.json'), fetch: async () => '', connectors: []});
    const server = startServer({catalog, library, port: 0, log: () => {}, imageDir: join(directory, 'img'), root: () => chosen, webRoot: join(directory, 'no-web')});
    await new Promise(resolve => (server.listening ? resolve() : server.once('listening', resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      assert.match(await (await fetch(base + '/holy/')).text(), /Holy propia/);
      chosen = tv;
      assert.match(await (await fetch(base + '/holy/')).text(), /Holy de la TV/);
      const queue = await fetch(base + '/holy-api/queue', {method: 'POST', headers: {'Content-Type': 'text/plain'}, body: JSON.stringify({item: {url: 'https://x.example/a'}})});
      // The Mac's real route answers now (an unknown site is refused), not the old 501 stand-in.
      assert.notEqual(queue.status, 501);
      assert.doesNotMatch(await queue.text(), /aún no tiene/);
    } finally { server.close(); catalog.stop(); }
  });

  // A shared profile as the Mac 0.9.31 might write it: its queue at the library's top level,
  // a removal marker inside tasteMeta, and its own fields outside the library.
  const item = {source: 'jkanime', kind: 'anime', url: 'https://jkanime.net/one-piece/7/', show: 'https://jkanime.net/one-piece/', title: 'One Piece', episode: 7, genres: ['Aventura']};
  const queue = [{url: 'https://cuevana3c.pro/pelicula/coda', title: 'CODA', kind: 'movie', at: 1794400000000}];
  const macProfile = () => ({v: 1, updated: 1794400000000, source: 'holy-mac', macOnly: {layout: 2},
    preferences: {searchEngine: 'google', bookmarksVersion: 2, categories: ['Anime'], favorites: [], queueView: 'grid'},
    library: {entries: [], votes: [], prefs: [], asked: {}, languages: {}, queue, queueOrder: ['https://cuevana3c.pro/pelicula/coda'],
      tasteMeta: {clock: 1794400000000, resetAt: 0, removedVotes: {}, removedPrefs: {}, removedEntries: {}, removedLanguages: {}, removedQueue: {'https://cuevana3c.pro/pelicula/amadeus': 1794300000000}}}});

  await check('Perfil de la TV: los campos que Windows no conoce («Mi cola») vuelven intactos a su sitio al reescribirlo', async () => {
    let remote = macProfile();
    const store = {async read() { return structuredClone(remote); }, async write(value) { remote = structuredClone(value); return true; }};
    const preferences = new Preferences(join(directory, 'pc-settings.json')), library = new Library(join(directory, 'pc-library.json'));
    const pc = new ProfileState({preferences, library});
    await pc.connect(store);
    library.start(item); library.progress(item.show, item.url, 60, 1400);
    assert.equal(await pc.flush(), true);
    assert.deepEqual(remote.library.queue, queue);
    assert.deepEqual(remote.library.queueOrder, ['https://cuevana3c.pro/pelicula/coda']);
    assert.deepEqual(remote.library.tasteMeta.removedQueue, {'https://cuevana3c.pro/pelicula/amadeus': 1794300000000});
    assert.deepEqual([remote.macOnly, remote.preferences.queueView], [{layout: 2}, 'grid']);
    assert.equal(remote.library.entries[0].t, 60, 'and Windows still adds its own progress');
    assert.equal(remote.library.foreign, undefined, 'the internal wrapper never travels');
    // Kept on disk too, so a restart before the next connection loses nothing.
    assert.deepEqual(new Library(join(directory, 'pc-library.json')).foreign.queue, queue);
  });

  await check('Esos campos nunca llevan enlaces firmados ni credenciales', () => {
    const dirty = macProfile();
    dirty.library.player = {url: 'https://player.example/v?token=SECRET'};
    dirty.library.login = 'https://user:SECRET@site.example/';
    dirty.library.sessionToken = 'SECRET';
    const clean = cleanProfile(dirty);
    assert.equal(JSON.stringify(clean).includes('SECRET'), false);
    assert.deepEqual(clean.library.foreign.queue, queue);
    assert.equal(JSON.stringify(cleanProfile({...macProfile(), unknown: 'secret'})).includes('secret'), false, 'outside the library: not in the snapshot');
  });

  await check('Sincronización directa entre computadoras: la cola de la Mac llega y vuelve sin perderse, con huella coincidente', async () => {
    const mac = new Library(join(directory, 'mac-library.json')), pc = new Library(join(directory, 'pc2-library.json'));
    Object.assign(mac, {foreign: {queue}});
    const key = 'a'.repeat(64);
    const macSide = new SyncProtocol({replica: new LibraryReplica(mac), identity: 'mac-node', key: () => key});
    const pcSide = new SyncProtocol({replica: new LibraryReplica(pc), identity: 'pc-node', key: () => key});
    const request = macSide.request();
    assert.deepEqual(request.library.queue, queue, 'travels where the Mac keeps it');
    assert.equal(request.library.foreign, undefined);
    const response = pcSide.accept(request, sign(request, key));
    assert.deepEqual(pc.foreign.queue, queue);
    assert.equal(libraryHash(pc), libraryHash(mac));
    assert.equal(macSide.receive(request, response, sign(response, key)), request.hash);
    // A library without unknown fields keeps exactly the previous travelling form (and hash).
    const plain = new Library(join(directory, 'plain.json'));
    assert.deepEqual(Object.keys(wireLibrary(cleanProfile({v: 1, preferences: {categories: [], favorites: []}, library: plain}).library)).sort(), ['asked', 'entries', 'languages', 'prefs', 'tasteMeta', 'votes']);
  });

  console.log(`Holy más nuevo en la TV: ${passed} pruebas correctas.`);
} finally { rmSync(directory, {recursive: true, force: true}); }
