import assert from 'node:assert/strict';
import net from 'node:net';
import {createRequire} from 'node:module';
import {refreshDeviceList} from './inspector-tunnel.mjs';
import {createDoctor} from './holy/doctor.mjs';
import {createDesktopRepair} from '../desktop/shared/desktop-repair.mjs';
import {RepairJournal} from '../desktop/shared/repair-journal.mjs';
import {subnetHosts, scanPort, findMovedTv, createTvFinder, tcpOpen, writeProfileHost, parseNeighbors, normalizeMac} from '../desktop/shared/tv-discovery.mjs';
import {mkdtempSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// The TV changes IP by DHCP (.134 → .154 → .155, 18–19/11). Simulated network, no TV.
let passed = 0;
const check = async (name, fn) => { await fn(); passed++; };

await check('Solo la /24 propia de red local, sin esta computadora', () => {
  const hosts = subnetHosts('192.168.1.65');
  assert.equal(hosts.length, 253); assert.ok(!hosts.includes('192.168.1.65')); assert.equal(hosts[0], '192.168.1.1');
  assert.deepEqual(subnetHosts('8.8.8.8'), []); assert.deepEqual(subnetHosts(''), []); assert.equal(subnetHosts('172.20.0.9').length, 253);
});

const network = {'192.168.1.20': true, '192.168.1.155': true, '192.168.1.200': true};
const open = async host => !!network[host];

await check('Encuentra solo la TV que acepta la llave (no otra LG ni un aparato con el puerto abierto)', async () => {
  const tried = [];
  const result = await findMovedTv({current: '192.168.1.154', lan: '192.168.1.65', open, verify: async host => { tried.push(host); return host === '192.168.1.155'; }});
  assert.equal(result.host, '192.168.1.155'); assert.equal(result.candidates, 3);
  assert.deepEqual(tried, ['192.168.1.20', '192.168.1.155']);
  const none = await findMovedTv({current: '192.168.1.154', lan: '192.168.1.65', open, verify: async () => false});
  assert.equal(none.host, '');
});

await check('scanPort usa sockets reales', async () => {
  const server = net.createServer(socket => socket.end()).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const {port} = server.address();
  assert.equal(await tcpOpen('127.0.0.1', port), true);
  assert.deepEqual(await scanPort(['127.0.0.1'], port), ['127.0.0.1']);
  server.close();
  assert.equal(await tcpOpen('127.0.0.1', port, 500), false);
});

function finder(over = {}) {
  let time = 0, saved = '', address = {host: '192.168.1.154', port: 9922, configured: true};
  const events = [];
  const f = createTvFinder({address: () => address, lan: () => '192.168.1.65', profile: () => ({privateKey: {openSsh: 'k'}}),
    save: ip => { saved = ip; address = {...address, host: ip}; }, log: (event, data) => events.push([event, data.state]),
    now: () => time, open, verify: async host => host === '192.168.1.155', ...over});
  return {f, events, saved: () => saved, tick: ms => { time += ms; }, setNetwork: (ip, on) => { network[ip] = on; }};
}

await check('Fuera de línea y la IP guardada mudo: guarda la nueva', async () => {
  const t = finder();
  assert.equal(t.f.maybe('connected'), null); assert.equal(t.f.maybe('waiting'), null); assert.equal(t.f.maybe('standby'), null);
  const result = await t.f.maybe('offline');
  assert.deepEqual(result, {found: '192.168.1.155', from: '192.168.1.154', via: 'scan', tip: ''});
  assert.equal(t.saved(), '192.168.1.155'); assert.deepEqual(t.events, [['tv-moved', 'found']]);
});

await check('No busca si la IP guardada contesta (la TV está, solo falla otra cosa)', async () => {
  const t = finder({address: () => ({host: '192.168.1.155', port: 9922, configured: true})});
  assert.deepEqual(await t.f.maybe('offline'), {skipped: 'answers'}); assert.equal(t.saved(), '');
});

await check('TV apagada: espera cada vez más entre búsquedas, sin cambiar nada', async () => {
  const t = finder({verify: async () => false});
  assert.deepEqual(await t.f.maybe('offline'), {found: ''});
  t.tick(30000); assert.equal(t.f.maybe('offline'), null);
  t.tick(31000); assert.deepEqual(await t.f.maybe('offline'), {found: ''});
  t.tick(61000); assert.equal(t.f.maybe('offline'), null, 'segunda espera de 2 min');
  t.tick(60000); assert.deepEqual(await t.f.maybe('offline'), {found: ''});
  assert.equal(t.saved(), ''); assert.ok(t.events.every(([event]) => event === 'tv-search'));
  assert.deepEqual(await t.f.search(), {found: ''}, 'el Doctor busca ya, sin esperar el turno');
});

await check('Sin perfil webOS no busca; una búsqueda a la vez', async () => {
  assert.deepEqual(await finder({profile: () => undefined}).f.maybe('offline'), {skipped: 'not-configured'});
  let release;
  const t = finder({find: () => new Promise(resolve => { release = resolve; })});
  const first = t.f.maybe('offline');
  await new Promise(resolve => setImmediate(resolve));
  t.tick(120000); assert.equal(t.f.maybe('offline'), null); assert.equal(t.f.busy, true);
  release({host: ''}); await first; assert.equal(t.f.busy, false);
});

await check('El SDK usa la IP nueva sin reiniciar el servicio (relee novacom-devices.json)', () => {
  const Appdata = createRequire(import.meta.url)('@webos-tools/cli/lib/base/cli-appdata');
  const data = new Appdata(), original = data.deviceList;
  try {
    refreshDeviceList({read: () => [{name: 'lg-lab', host: '192.168.1.155'}]});
    assert.equal(new Appdata().getDeviceList().find(d => d.name === 'lg-lab').host, '192.168.1.155');
    refreshDeviceList({read: () => { throw Error('roto'); }});
    refreshDeviceList({read: () => []});
    assert.equal(new Appdata().getDeviceList()[0].host, '192.168.1.155', 'un archivo roto o vacío no borra la copia');
  } finally { data.deviceList = original; }
});

await check('Doctor de la TV: si no responde, busca la TV y dice dónde quedó o qué revisar', async () => {
  const make = findTv => {
    const runtime = {state: 'offline', disconnect: async () => {}};
    const catalog = {items: [{}], updatedAt: Date.now(), sources: () => [], refresh: async () => {}};
    return createDoctor({catalog, library: {entries: []}, runtime, startedAddress: '10.0.0.2', currentAddress: () => '10.0.0.2', tv: () => ({host: '192.168.1.154', port: 9922}),
      autostart: {status: async () => ({installed: true, loaded: true}), install: async () => {}}, supervised: true, restart: () => {}, probe: async () => false, rss: () => 1e8, log: () => {}, findTv});
  };
  let searches = 0;
  const found = make(async () => { searches++; return {found: '192.168.1.155', from: '192.168.1.154'}; });
  assert.equal((await found.diagnose()).checks.find(item => item.id === 'tv-net').fix, 'find-tv');
  const result = await found.prescribe();
  assert.equal(searches, 1); assert.match(result.done.find(item => item.fix === 'find-tv').text, /ahora está en 192\.168\.1\.155/);
  const off = await make(async () => ({found: ''})).prescribe();
  const missing = off.done.find(item => item.fix === 'find-tv');
  assert.equal(missing.ok, false); assert.match(missing.text, /enciéndela/);
  const old = await make(undefined).diagnose();
  assert.equal(old.checks.find(item => item.id === 'tv-net').fix, null, 'sin buscador, solo el consejo');
});

await check('Doctor del panel: TV inaccesible → la busca, guarda y despierta; no la encuentra → espera sin reiniciar', async () => {
  const base = {state: 'offline', running: true, tv: {configured: true, needsUpdate: false}, tvReachable: false};
  const recovery = {restore: () => ({restored: false}), capture() {}, keyPresent: () => true};
  let state = {...base}, wakes = 0, restarts = 0;
  const repair = createDesktopRepair({status: async () => state, recovery, start: async () => {}, restart: async () => { restarts++; },
    wake: async () => { wakes++; state = {...base, state: 'waiting', tvReachable: true}; }, journal: new RepairJournal(), verifyAttempts: 2, verifyDelay: 1,
    findTv: async () => ({found: '192.168.1.155', from: '192.168.1.154'})});
  const fixed = await repair();
  assert.equal(fixed.diagnosis.code, 'tv-unreachable'); assert.equal(wakes, 1); assert.equal(fixed.state, 'waiting');
  const mismatch = {...base, state: 'setup', tvReachable: true, tv: {configured: true, needsUpdate: true}};
  state = {...mismatch};
  const reconciled = await createDesktopRepair({status: async () => state, recovery, start: async () => {}, restart: async () => { restarts++; }, wake: async () => { wakes++; },
    journal: new RepairJournal(), verifyAttempts: 1, findTv: async () => ({found: '192.168.1.98', from: '192.168.1.154', reconciled: true})})();
  assert.equal(reconciled.diagnosis.code, 'tv-address-mismatch'); assert.equal(reconciled.repair.outcome, 'pending', 'el servicio aún no lee la IP nueva: pendiente, no bloqueado');
  wakes = 1;
  assert.ok(fixed.actions.some(text => /ahora está en 192\.168\.1\.155/.test(text)));
  state = {...base};
  const none = await createDesktopRepair({status: async () => state, recovery, start: async () => {}, restart: async () => { restarts++; }, wake: async () => { wakes++; },
    journal: new RepairJournal(), findTv: async () => ({found: ''})})();
  assert.equal(none.repair.outcome, 'waiting'); assert.equal(none.repair.ok, true); assert.equal(wakes, 1); assert.equal(restarts, 0);
  assert.ok(none.actions.some(text => /enciéndela/.test(text)));
});

await check('28/11: guardado cortado (configuración .98, perfil .154) → se queda con la que acepta la llave y la guarda en los dos', async () => {
  let saved = '';
  const scans = [];
  const f = createTvFinder({address: () => ({host: '192.168.1.98', port: 9922, configured: true, needsUpdate: true}), lan: () => '192.168.1.65',
    profile: () => ({host: '192.168.1.154', privateKey: {openSsh: 'k'}}), save: ip => { saved = ip; }, open: async host => host === '192.168.1.98',
    verify: async host => host === '192.168.1.98', find: async options => { scans.push(options); return {host: ''}; }});
  assert.equal(f.maybe('waiting'), null);
  const result = await f.maybe('setup');
  assert.deepEqual(result, {found: '192.168.1.98', from: '192.168.1.154', reconciled: true});
  assert.equal(saved, '192.168.1.98'); assert.equal(scans.length, 0, 'sin buscar en la red');
  // Neither answers: the network search skips both known addresses.
  const g = createTvFinder({address: () => ({host: '192.168.1.98', port: 9922, configured: true, needsUpdate: true}), lan: () => '192.168.1.65',
    profile: () => ({host: '192.168.1.154', privateKey: {openSsh: 'k'}}), save: () => {}, open: async () => false, verify: async () => false,
    find: async options => { scans.push(options); return {host: ''}; }});
  await g.search();
  assert.deepEqual(scans[0].exclude, ['192.168.1.98', '192.168.1.154']);
});

await check('El perfil webOS se escribe directo en su archivo: solo cambia el host de esta TV y no llama a la herramienta', () => {
  const dir = mkdtempSync(join(tmpdir(), 'holy-registry-'));
  try {
    const file = join(dir, 'novacom-devices.json');
    const devices = [{name: 'emulator', host: '127.0.0.1'}, {name: 'lg-lab', host: '192.168.1.154', port: 9922, passphrase: 'FIXTURE'}];
    writeFileSync(file, JSON.stringify(devices));
    let added = 0;
    const registry = () => ({file, devices: JSON.parse(readFileSync(file, 'utf8'))});
    writeProfileHost('192.168.1.98', {registry, device: () => 'lg-lab', add: () => { added++; }});
    const after = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(after, [devices[0], {...devices[1], host: '192.168.1.98'}]); assert.equal(added, 0);
    writeProfileHost('192.168.1.98', {registry: () => ({file, devices: [{name: 'otro'}]}), device: () => 'lg-lab', add: () => { added++; }});
    assert.equal(added, 1, 'sin perfil: lo crea la herramienta');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

await check('Tabla de vecinos (arp) de Windows y macOS: IP y MAC, sin multicast, broadcast ni sin resolver', () => {
  const windows = 'Interfaz: 192.168.1.65 --- 0x8\r\n  Dirección de Internet          Dirección física      Tipo\r\n  192.168.1.98          c4-e5-32-8b-52-a8     dinámico\r\n  192.168.1.255         ff-ff-ff-ff-ff-ff     estático\r\n  224.0.0.22            01-00-5e-00-00-16     estático\r\n  192.168.1.7           00-00-00-00-00-00     no válido\r\n';
  assert.deepEqual(parseNeighbors(windows), [{ip: '192.168.1.98', mac: 'c4:e5:32:8b:52:a8'}]);
  const mac = '? (192.168.1.98) at c4:e5:3:8b:52:a8 on en0 ifscope [ethernet]\n? (192.168.1.1) at (incomplete) on en0 ifscope [ethernet]\n';
  assert.deepEqual(parseNeighbors(mac), [{ip: '192.168.1.98', mac: 'c4:e5:03:8b:52:a8'}]);
  assert.equal(normalizeMac('C4-E5-32-8B-52-A8'), 'c4:e5:32:8b:52:a8'); assert.equal(normalizeMac('nada'), '');
});

const TV_MAC = 'c4:e5:32:8b:52:a8';
await check('Con la MAC conocida: la encuentra en la tabla de vecinos con una sola prueba, sin recorrer la red', async () => {
  network['192.168.1.77'] = true;
  let scans = 0;
  const t = finder({macs: () => [TV_MAC], neighbors: async () => [{ip: '192.168.1.20', mac: 'aa:bb:cc:00:00:01'}, {ip: '192.168.1.77', mac: TV_MAC}],
    verify: async host => host === '192.168.1.77', find: async () => { scans++; return {host: '', candidates: 0}; }});
  const result = await t.f.maybe('offline');
  assert.equal(result.found, '192.168.1.77'); assert.equal(result.via, 'mac'); assert.equal(scans, 0); assert.equal(t.saved(), '192.168.1.77');
  assert.match(result.tip, /reserva 192\.168\.1\.77 para la MAC c4:e5:32:8b:52:a8/);
  delete network['192.168.1.77'];
});

await check('La MAC apunta a una IP que no acepta la llave → sigue con la búsqueda completa', async () => {
  network['192.168.1.77'] = true;
  const t = finder({macs: () => [TV_MAC], neighbors: async () => [{ip: '192.168.1.77', mac: TV_MAC}]});
  const result = await t.f.maybe('offline');
  assert.equal(result.found, '192.168.1.155'); assert.equal(result.via, 'scan');
  delete network['192.168.1.77'];
});

await check('Holy en la TV llama desde otra IP → se comprueba con la llave y se sigue; una vez por minuto por dirección', async () => {
  const t = finder();
  assert.equal(t.f.hint('192.168.1.154'), null, 'la guardada no es pista');
  assert.equal(t.f.hint('no-ip'), null);
  assert.deepEqual(await t.f.hint('192.168.1.20'), {found: ''}, 'otro aparato: no la acepta la llave');
  assert.equal(t.f.hint('192.168.1.20'), null, 'no insiste en el mismo minuto'); assert.equal(t.saved(), '');
  const result = await t.f.hint('192.168.1.155');
  assert.equal(result.found, '192.168.1.155'); assert.equal(result.via, 'request'); assert.equal(t.saved(), '192.168.1.155');
});

await check('Conectada: aprende la MAC de la TV una vez por IP', async () => {
  const learnt = [];
  let reads = 0;
  const t = finder({macs: () => learnt, remember: mac => learnt.unshift(mac), neighbors: async () => { reads++; return [{ip: '192.168.1.154', mac: TV_MAC}]; }});
  assert.equal(await t.f.learn(), TV_MAC); assert.deepEqual(learnt, [TV_MAC]); assert.deepEqual(t.events, [['tv-mac', 'learnt']]);
  await t.f.learn(); assert.equal(reads, 1, 'misma IP: no vuelve a leer la tabla');
});

await check('Al despertar la computadora se busca ya, sin la espera acumulada de la noche', async () => {
  const t = finder({verify: async () => false});
  await t.f.maybe('offline'); t.tick(61000); await t.f.maybe('offline'); t.tick(61000);
  assert.equal(t.f.maybe('offline'), null, 'en espera creciente');
  t.f.reset();
  assert.deepEqual(await t.f.maybe('offline'), {found: ''});
});

await check('El servicio aprende la MAC, se reinicia al despertar y el servidor pasa las pistas de la TV', () => {
  const host = readFileSync(new URL('../desktop/shared/desktop-host.mjs', import.meta.url), 'utf8');
  const server = readFileSync(new URL('./holy/server.mjs', import.meta.url), 'utf8');
  assert.match(host, /tvHint:ip=>tvFinder\.hint\(ip\)\?\.then\(tvMoved\)/);
  assert.match(host, /runtime\.state==='connected'\)tvFinder\.learn\(\)/);
  assert.match(host, /Date\.now\(\)-lastTick>60000\)tvFinder\.reset\(\)/);
  assert.match(server, /req\.headers\.origin === 'null' && ip !== currentTV\(\)\) \{ try \{ tvHint\(ip\);/);
});

console.log(`${passed} comprobaciones de la TV con otra IP: MAC, pistas de Holy, búsqueda en la red, solo con la llave propia, espera creciente y sin TV.`);
