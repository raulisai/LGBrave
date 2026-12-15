// The pause menu over One Pace (pixeldrain's bare MP4 page) and the One Pace episode list.
// 09/12: on the TV the menu showed unstyled and a click on «Capítulos» fell through to the
// video (it played again): pixeldrain's files carry `default-src 'self'`, which refuses <style>.
import assert from 'node:assert/strict';
import {holyEndCard, curtainSource} from './holy/page-scripts.mjs';
import {HolyBridge, directVideoFile} from './holy/holy-bridge.mjs';
import {episodeRows} from '../src/holy.js';

let passed = 0;
const check = async (name, fn) => { try { await fn(); passed++; } catch (error) { console.error('FAIL ' + name); throw error; } };

// A small DOM: enough for the card's elements, classes, listeners and shadow root.
class Node {
  constructor(tag) {
    Object.assign(this, {tagName: tag, children: [], className: '', textContent: '', style: {}, listeners: {}, attrs: {}});
    const self = this;
    this.classList = {
      toggle(name, on) { const set = new Set(self.className.split(' ').filter(Boolean)); if (on) set.add(name); else set.delete(name); self.className = [...set].join(' '); },
      contains(name) { return self.className.split(' ').includes(name); }
    };
  }
  append(...nodes) { for (const node of nodes) { this.children.push(node); node.parentNode = this; } }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(node => node !== this); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  setAttribute(name, value) { this.attrs[name] = value; }
  attachShadow() { this.shadow = new Node('#shadow'); return this.shadow; }
  fire(type) { let stopped = false; for (const fn of this.listeners[type] || []) fn({preventDefault() {}, stopPropagation() { stopped = true; }}); return stopped; }
}
const all = (node, out = []) => { out.push(node); for (const child of node.children) all(child, out); if (node.shadow) all(node.shadow, out); return out; };
const text = node => all(node).map(entry => entry.textContent).join(' ');
const page = ({sheets = true} = {}) => {
  const sent = [];
  const html = new Node('html');
  globalThis.document = {documentElement: html, createElement: tag => new Node(tag), createElementNS: (_ns, tag) => new Node(tag),
    createTextNode: value => Object.assign(new Node('#text'), {textContent: value}), querySelector: () => null};
  globalThis.window = {__lgLabCommand: payload => sent.push(JSON.parse(payload))};
  window.top = window;
  globalThis.requestAnimationFrame = fn => fn();
  if (sheets) globalThis.CSSStyleSheet = class { replaceSync(css) { this.css = css; } };
  else delete globalThis.CSSStyleSheet;
  return {html, sent, card: () => html.children.find(node => node.tagName === 'holy-end')};
};
const cleanup = () => { for (const name of ['document', 'window', 'requestAnimationFrame', 'CSSStyleSheet']) delete globalThis[name]; };
const pause = {mode: 'pause', title: 'One Pace', next: 'Romance Dawn 01 · El amanecer de la aventura', start: 0, at: 819, duration: 1077, buttons: [
  {label: 'Seguir viendo', icon: 'play'}, {label: 'Siguiente', detail: 'Romance Dawn 02', icon: 'next', image: 'https://onepace.net/still.jpg'},
  {label: 'Idioma', detail: 'Español latino', icon: 'language'}, {label: 'Capítulos', detail: 'Ver la lista completa', icon: 'list'}]};

await check('The pause menu is styled by a constructed sheet, which a strict CSP does not refuse', () => {
  const {card} = page();
  try {
    assert.equal(holyEndCard(pause), true);
    const root = card().shadow;
    assert.equal(root.adoptedStyleSheets?.length, 1);
    assert.match(root.adoptedStyleSheets[0].css, /\.a\{pointer-events:auto/);
    assert.ok(!all(root).some(node => node.tagName === 'style'), 'no <style> element for the CSP to refuse');
  } finally { cleanup(); }
});

await check('Without constructed sheets it still falls back to <style>', () => {
  const {card} = page({sheets: false});
  try { holyEndCard(pause); assert.ok(all(card().shadow).some(node => node.tagName === 'style' && /\.acts/.test(node.textContent))); } finally { cleanup(); }
});

await check('It opens lit on «Seguir viendo», with the time, the next part\'s picture and every choice', () => {
  const {card} = page();
  try {
    holyEndCard(pause);
    const buttons = all(card()).filter(node => node.tagName === 'button');
    assert.deepEqual(buttons.map(node => node.classList.contains('f')), [true, false, false, false]);
    assert.ok(buttons[1].classList.contains('wide') && all(buttons[1]).some(node => /url\("https:\/\/onepace\.net\/still\.jpg"\)/.test(node.style.backgroundImage || '')));
    const words = text(card());
    for (const expected of ['EN PAUSA', 'One Pace', 'Romance Dawn 01', '13:39', '17:57', 'quedan 4 min', 'Capítulos', 'Ver la lista completa', 'Aceptar', 'Controles del vídeo']) assert.ok(words.includes(expected), expected);
    assert.ok(all(card()).filter(node => node.tagName === 'svg').length >= 4, 'drawn icons, not font glyphs the TV lacks');
  } finally { cleanup(); }
});

await check('A click chooses and never reaches the video; the pointer moves the lit option', () => {
  const {card, sent} = page();
  try {
    holyEndCard(pause);
    const buttons = all(card()).filter(node => node.tagName === 'button');
    assert.equal(buttons[3].fire('click'), true, 'the click stops at the button');
    buttons[2].fire('mouseenter');
    assert.deepEqual(sent, [{action: 'card', choose: 3}, {action: 'card', focus: 2}]);
    assert.deepEqual(buttons.map(node => node.classList.contains('f')), [false, false, true, false]);
    window.__holyEnd.focus(-1, true);
    assert.ok(text(card()).includes('Volver al menú'), 'out of the menu, the hint says how to come back');
  } finally { cleanup(); }
});

await check('The loading curtain uses a constructed sheet as well', () => {
  const {card} = page();
  try {
    globalThis.location = {href: 'https://pixeldrain.net/api/file/abcdEF12'}; globalThis.MutationObserver = class { observe() {} disconnect() {} };
    new Function(curtainSource({homes: ['http://mac/holy/'], title: 'One Pace', message: 'Preparando el vídeo…'}))();
    const host = document.documentElement.children.find(node => node.tagName === 'holy-curtain');
    assert.equal(host.shadow.adoptedStyleSheets?.length, 1);
    assert.ok(!all(host.shadow).some(node => node.tagName === 'style'));
    void card;
  } finally { cleanup(); delete globalThis.location; delete globalThis.MutationObserver; }
});

await check('Only pixeldrain\'s bare files lift the page policy, and the next page gets it back', async () => {
  assert.equal(directVideoFile('https://pixeldrain.net/api/file/jjAv2tAf'), true);
  assert.equal(directVideoFile('https://pixeldrain.com/api/file/jjAv2tAf?download'), true);
  for (const url of ['https://pixeldrain.net/u/jjAv2tAf', 'https://jkanime.net/x/', 'https://evil.example/pixeldrain.net/api/file/jjAv2tAf', 'http://pixeldrain.net/api/file/jjAv2tAf']) assert.equal(directVideoFile(url), false, url);
  const calls = [];
  const session = {item: {title: 'One Pace'}};
  const bridge = {session, stopped: false, cdp: {call: async (method, params) => { calls.push([method, params?.enabled ?? params?.url]); return {}; }},
    recordPlayback() {}, resetStallClocks() {}, prepareDocument: async () => {}, beginNavigation() {}, status: async () => {}};
  await HolyBridge.prototype.openServer.call(bridge, session, 'https://pixeldrain.net/api/file/jjAv2tAf');
  await HolyBridge.prototype.openServer.call(bridge, session, 'https://jkanime.net/jkplayer/um?e=1');
  await HolyBridge.prototype.openServer.call(bridge, session, 'https://ok.ru/videoembed/1');
  assert.deepEqual(calls, [['Page.setBypassCSP', true], ['Page.navigate', 'https://pixeldrain.net/api/file/jjAv2tAf'],
    ['Page.setBypassCSP', false], ['Page.navigate', 'https://jkanime.net/jkplayer/um?e=1'], ['Page.navigate', 'https://ok.ru/videoembed/1']]);
});

const show = {source: 'onepace', kind: 'anime', title: 'One Pace', show: 'https://onepace.net/es-419/watch', overview: 'One Piece sin relleno'};
const part = (n, label, extra = {}) => ({url: 'https://onepace.net/go/p' + n, episode: n, label, still: 'https://onepace.net/s' + n + '.jpg', ...extra});
const seasons = [
  {title: 'Romance Dawn', episodes: [part(1, 'Romance Dawn 01 · El amanecer', {overview: 'Luffy zarpa.'}), part(2, 'Romance Dawn 02 · El hombre')]},
  {title: 'Ciudad Orange', episodes: [part(3, 'Ciudad Orange 01 · Buggy'), part(4, 'Ciudad Orange 02 · Tesoro')]},
  {title: 'Wano · partes 1–50', episodes: [part(5, 'Wano 01 · Llegada')]},
  {title: 'Isla Gunkan', episodes: [part(6, 'Isla Gunkan')]}];

await check('Episode cards: the part\'s own name and description, numbers, and the arc\'s count', () => {
  const rows = episodeRows(show, seasons);
  assert.deepEqual(rows.map(row => row.note), ['2 capítulos', '2 capítulos', '1 capítulo', '1 capítulo']);
  assert.deepEqual(rows.flatMap(row => row.items.map(item => item.name || '')), ['El amanecer', 'El hombre', 'Buggy', 'Tesoro', 'Llegada', '']);
  assert.equal(rows[0].items[0].overview, 'Luffy zarpa.');
  assert.equal(rows[0].items[1].overview, 'One Piece sin relleno', 'the series\' summary when a part has none');
  assert.ok(rows.flat().every(row => row.items.every(item => item.ep && !item.watched && !item.resume && !item.upNext)));
});

await check('Episode cards: the part in progress, the ones before it seen, the one after a finished part next', () => {
  const half = episodeRows(show, seasons, {url: 'https://onepace.net/go/p3', episode: 3, t: 600, duration: 1200, finished: false}).flatMap(row => row.items);
  assert.deepEqual(half.map(item => [item.watched || false, item.resume || false, item.upNext || false]), [[true, false, false], [true, false, false], [false, true, false], [false, false, false], [false, false, false], [false, false, false]]);
  assert.equal(half[2].percent, 50); assert.equal(half[2].t, 600);
  const done = episodeRows(show, seasons, {url: 'https://onepace.net/go/p2', episode: 2, t: 1190, duration: 1200, finished: true});
  assert.deepEqual(done.flatMap(row => row.items).map(item => [item.watched || false, item.upNext || false]), [[true, false], [true, false], [false, true], [false, false], [false, false], [false, false]]);
  assert.equal(done[0].note, '2 capítulos · visto');
  // Another series' entry, or none, marks nothing.
  assert.ok(episodeRows(show, seasons, {url: 'https://elsewhere.example/9', episode: 9, t: 99, duration: 1000}).flatMap(row => row.items).every(item => !item.watched && !item.resume && !item.upNext));
});

// The bridge with a fake TV page: one video, paused or playing at will.
const bridgeFixture = async ({ previousDelay = 0 } = {}) => {
  const {Library} = await import('./holy/library.mjs');
  const {mkdtempSync} = await import('node:fs'), {tmpdir} = await import('node:os'), {join} = await import('node:path');
  const directory = mkdtempSync(join(tmpdir(), 'holy-pause-ui-'));
  const calls = [], drawn = [], resolved = [];
  const state = { video: { t: 100, d: 1600, paused: false, ready: 4, area: 1, ended: false } };
  const cdp = {
    async call(method, params = {}) {
      calls.push({ method, params });
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: 'https://example.com/' } } };
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: String(calls.length) };
      if (method === 'Runtime.evaluate') return { result: { value: { url: 'https://pixeldrain.net/api/file/abcdEF12', top: true, videos: [state.video], action: '' } } };
      return {};
    },
    async evaluate(expression) { drawn.push(expression); return 'https://example.com/'; },
    onEvent() { return () => {}; }
  };
  const SHOWURL = 'https://onepace.net/es-419/watch';
  const entry = n => ({ url: 'https://onepace.net/go/p' + n, episode: n, label: 'Parte ' + n, still: 'https://onepace.net/s' + n + '.jpg' });
  const catalog = { version: 1, find: () => null, pageFallback: () => false, similar: () => [],
    resolve: async (item, options) => { resolved.push([item.url, options?.kind || '']); return { url: 'https://pixeldrain.net/api/file/abcdEF' + String(item.episode).padStart(2, '0') }; },
    next: async item => entry(item.episode + 1),
    previous: item => new Promise(resolve => setTimeout(resolve, previousDelay, entry(item.episode - 1))) };
  const bridge = await new HolyBridge(cdp, { preferencesFile: join(directory, 'settings.json'), catalog, library: new Library(join(directory, 'library.json')), recorder: false, pauseDelay: 20 }).start();
  clearInterval(bridge.watchTimer);
  bridge.contexts.set(5, { id: 5, auxData: { isDefault: true, frameId: 'main' } });
  bridge.remoteContexts.add(9);
  await bridge.command({ action: 'play', value: { source: 'onepace', kind: 'anime', title: 'One Pace', show: SHOWURL, url: entry(21).url, episode: 21, subtitle: 'Parte 21' } });
  bridge.frames.set(bridge.mainFrame, 'https://pixeldrain.net/api/file/abcdEF12'); bridge.navigation.phase = 'complete';
  await new Promise(resolve => setTimeout(resolve, 60));
  await bridge.watch();
  assert.equal(bridge.session.phase, 'playing');
  const pause = async () => { state.video = { ...state.video, paused: true }; await bridge.watch(); await new Promise(resolve => setTimeout(resolve, 40)); await bridge.watch(); };
  return { bridge, calls, drawn, resolved, state, pause, panels: () => drawn.filter(expression => expression.includes('"mode":"pause"')) };
};

await check('The pause menu shows at once even when the site\'s episode list is slow, and adds «Anterior» later', async () => {
  const f = await bridgeFixture({ previousDelay: 250 });
  f.bridge.neighbourWait = 30;
  const before = Date.now();
  await f.pause();
  assert.equal(f.bridge.session.card?.kind, 'pause');
  assert.ok(Date.now() - before < 200, 'not held behind the slow list');
  assert.equal(f.panels().length, 1);
  assert.ok(!f.panels()[0].includes('Anterior'), 'drawn before the previous part was known');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.ok(f.panels().at(-1).includes('Anterior') && f.panels().at(-1).includes('Parte 20'), 'redrawn once it arrived');
  assert.deepEqual(f.bridge.session.card.options.map(option => option.action), ['resume', 'play', 'play', 'episodes']);
  // Pictures go through Holy's own proxy (onepace.net refuses them to pixeldrain's page).
  // …and ask for a copy near the card's size (w=400).
  const proxied = new URL('/holy-api/img?u=' + encodeURIComponent('https://onepace.net/s22.jpg') + '&w=400', f.bridge.home).href;
  assert.ok(f.panels().at(-1).includes(proxied), 'the next part\'s picture comes from Holy');
  assert.equal(f.bridge.picture('http://x.example/a.jpg'), '');
  await f.bridge.stop();
});

await check('Two minutes before the end the next part is resolved, once, in the language being watched', async () => {
  const f = await bridgeFixture();
  f.bridge.session.versions = [{ id: 'dub', kind: 'dub', label: 'Español latino' }]; f.bridge.session.version = 'dub';
  f.state.video = { ...f.state.video, t: 1400 }; await f.bridge.watch();
  assert.ok(!f.resolved.some(([url]) => url.endsWith('/p22')), 'not yet with 200 s left');
  f.state.video = { ...f.state.video, t: 1490 }; await f.bridge.watch();
  f.state.video = { ...f.state.video, t: 1495 }; await f.bridge.watch();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(f.resolved.filter(([url]) => url.endsWith('/p22')), [['https://onepace.net/go/p22', 'dub']]);
  await f.bridge.stop();
});

console.log(`test-holy-pause-ui: ${passed} correctas`);
