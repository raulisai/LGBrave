import { publicFetch, publicAddresses, readLimited } from './public-fetch.mjs';
import { HttpError } from './http-error.mjs';
import http from 'node:http';
import { DiagnosticLog } from '../diagnostics.mjs';
import { checkSite } from './site-registry.mjs';
import { SITES_PAGE } from './sites-page.mjs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, unlinkSync, renameSync } from 'node:fs';
import { isIP } from 'node:net';
import { resolve, extname, join, dirname } from 'node:path';
import { HOME_PATH, PORT } from './config.mjs';
import {safePath,tvAddress} from '../desktop-config.mjs';
import {publicHttpsURL,publicTarget} from './public-url.mjs';
import {WebPlayback} from './web-playback.mjs';
import { packHome } from '../../src/holy.js';

// Holy's server on the Mac: the home page (dist/), the rows it shows and a small
// image cache. Only devices on the local network may ask, and the image cache
// only fetches from the sites' own image hosts.
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.json': 'application/json' };
// Every connector's image hosts (test-holy-robust checks the catalogue's images are all covered).
export const IMAGE_HOSTS = /(^|\.)(anilist\.co|image\.tmdb\.org|jkdesa\.com|jkanime\.net|wp\.com|repelishd\.[a-z]{2,12}|cuevana3[a-z]?\.pro|doramasmp4\.cyou|animeyt\.cc|asialiveaction\.com|doramasflix\.(io|in)|doramasia\.com|mytsumi\.com|onlyflix\.to|ytimg\.com|cnddim\.xyz|onepace\.net)$/;
// Sites move their picture servers too (RePelisHD: img.repelishd.hair on 13/12, img.repelishd.ws
// on 15/12; 764 posters refused). A picture host named like one of the owner's sites is theirs:
// the label before the domain ending must equal the site's (img.repelishd.ws ↔ repelishd.blog).
export const brandOf = host => { const labels = String(host || '').toLowerCase().split('.').filter(Boolean); return labels.length >= 2 ? labels.at(-2) : ''; };
export function siteBrands(catalog) {
  const brands = new Set();
  try {
    for (const source of catalog?.sources?.() || []) {
      const connector = catalog.connector?.(source.id);
      for (const address of [catalog.sites?.currentSite?.(connector), connector?.site]) {
        let brand = ''; try { brand = brandOf(new URL(address).hostname); } catch { /* Not an address. */ }
        if (brand.length >= 5) brands.add(brand);
      }
    }
  } catch { /* A catalogue without sources has no extra brands. */ }
  return brands;
}
export const imageHostAllowed = (host, brands = new Set()) => IMAGE_HOSTS.test(host) || brands.has(brandOf(host));
// A copy near the size it is shown at (`w`: the card's width in TV pixels). The TV decodes every
// picture whole: a 1280×720 TMDB backdrop is 3.7 MB of memory and a 1440×1080 One Pace still 6 MB,
// inside 400 px cards. Only sites that publish smaller sizes are asked; others keep the original.
const TMDB_SIZES = [92, 154, 185, 300, 342, 500, 780, 1280];
const NEXT_SIZES = [640, 750, 828, 1080, 1200, 1920];
export function sizedImage(url, width) {
  const w = Math.round(Number(width));
  if (!(w >= 80 && w <= 1920)) return url;
  const want = w * 1.25; // focused cards grow a little
  try {
    const parsed = new URL(url);
    if (parsed.hostname === 'image.tmdb.org') {
      const match = /^\/t\/p\/(w\d+|original)\//.exec(parsed.pathname);
      const size = TMDB_SIZES.find(value => value >= want);
      const current = match?.[1] === 'original' ? Infinity : Number(match?.[1]?.slice(1));
      if (!match || !size || size >= current) return url;
      parsed.pathname = parsed.pathname.replace(match[0], `/t/p/w${size}/`);
      return parsed.href;
    }
    if (/(^|\.)onepace\.net$/.test(parsed.hostname) && /^\/_next\/static\/media\/[\w.-]+\.(?:jpe?g|png)$/i.test(parsed.pathname)) {
      const size = NEXT_SIZES.find(value => value >= want) || 1920;
      return `https://onepace.net/_next/image?url=${encodeURIComponent(parsed.pathname)}&w=${size}&q=75`;
    }
  } catch { /* Not an address: the proxy refuses it below. */ }
  return url;
}
const loopback = ip => ip === '::1' || (isIP(ip || '') === 4 && ip.startsWith('127.'));
const local = ip => {
  if (ip === '::1') return true;
  if (isIP(ip || '') !== 4) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
};
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

// The TV's address, read from the saved settings (cached a few seconds: it is asked per request).
let tvCache = { at: 0, host: '' };
function currentTV() {
  if (Date.now() - tvCache.at > 5000) { try { tvCache = { at: Date.now(), host: tvAddress().host || '' }; } catch { tvCache = { at: Date.now(), host: '' }; } }
  return tvCache.host;
}

// The packaged TV app is a file:// page, whose requests carry «Origin: null». So does any
// sandboxed iframe on any web page, so «null» is only believed when it comes from the TV itself
// and never for the few actions that change what this computer reads or runs (`strict`).
const trustedNull = (ip, tv) => !!tv && ip === tv;

// Names a browser may use to reach this server: addresses, `localhost`, a bare computer name
// (`djoker`) or a LAN-only suffix. A public domain here means DNS rebinding: a website whose name
// was re-pointed at this computer so the page can read the server as if it were its own.
const LOCAL_SUFFIX = /\.(localhost|local|lan|internal|localdomain|home\.arpa)$/i;
export function hostAllowed(req) {
  const raw = String(req.headers.host || '');
  if (!raw) return true;
  // A Host is «name[:port]»: anything with credentials, paths or spaces is not one.
  if (!/^[^\s/\\@?#]+$/.test(raw)) return false;
  try {
    const host = new URL('http://' + raw).hostname.replace(/^\[|\]$/g, '');
    return isIP(host) !== 0 || host === 'localhost' || !host.includes('.') || LOCAL_SUFFIX.test(host);
  } catch { return false; }
}

// A page on this network (any port) may read answers; the same pages may also write on Holy's own port.
function localOrigin(origin) {
  try {
    const url = new URL(origin), host = url.hostname.replace(/^\[|\]$/g, '');
    return ['http:', 'https:'].includes(url.protocol) && url.origin === origin && !url.username && !url.password &&
      (local(host) || /^[a-z0-9-]+(?:\.local)?$/i.test(host)) ? url : null;
  } catch { return null; }
}

// Which origin may read an answer: '*' for the TV's own app, the page's origin for pages on this
// network, nothing for any other website (so it cannot read tastes, history or addresses).
export function readOrigin(req, tv = currentTV()) {
  const origin = req.headers.origin;
  if (origin === undefined) return '';
  if (origin === 'null') return trustedNull(req.socket.remoteAddress?.replace('::ffff:', ''), tv) ? '*' : '';
  return localOrigin(origin) ? origin : '';
}

// Reading the catalogue is public within the LAN; changing tastes or asking the
// doctor to act is reserved to the packaged app, Holy homes and local controls.
export function mutationAllowed(req, port = PORT, { tv = currentTV(), strict = false } = {}) {
  const origin = req.headers.origin;
  const ip = req.socket.remoteAddress?.replace('::ffff:', '');
  if (origin === undefined) return req.headers['sec-fetch-site'] !== 'cross-site' && loopback(ip);
  if (origin === 'null') return !strict && trustedNull(ip, tv);
  // A bare «.local» name (mDNS/Bonjour, e.g. this Mac renamed to serve Holy at a friendly
  // address) only ever resolves inside this LAN by design (RFC 6762) — as safe a sign as a
  // private IP, and the only way a browser gets here by that name in the first place.
  const url = localOrigin(origin);
  if (!url) return false;
  const originPort = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (originPort !== port && originPort !== PORT) return false;
  // CORS/Origin is not device authentication, but an unrelated LAN webpage must not write.
  try { return url.host === new URL('http://' + req.headers.host).host; }
  catch { return false; }
}
// Actions that change which sites are read or that restart services: never from an opaque origin.
const STRICT = new Set(['/holy-api/sites', '/holy-api/doctor']);

// Small JSON bodies only (votes).
function body(req, limit = 16384) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    // Too big: keep draining (so the client still gets an answer) but stop storing.
    req.on('data', chunk => { size += chunk.length; if (size <= limit) chunks.push(chunk); });
    req.on('end', () => {
      if (size > limit) { reject(new HttpError(413, 'body_too_large', 'La petición supera el tamaño permitido.')); return; }
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('json');
        resolve(value);
      } catch { reject(Error('json')); }
    });
    req.on('error', reject);
  });
}

export function startServer({ catalog, library, doctor, peerSync, port = PORT, root = 'dist-holy', webRoot = 'dist-holy-web', imageDir = '.local/holy-images', log = console.log, status = () => ({}), fetchImage = publicFetch, diagnostics = new DiagnosticLog(), resolveHost } = {}) {
  const started = Date.now();
  const playback=new WebPlayback({library,file:join(dirname(imageDir),'web-playback-sessions.json')});
  mkdirSync(imageDir, { recursive: true });
  // Forget images not used for two weeks.
  for (const name of readdirSync(imageDir)) {
    const path = join(imageDir, name);
    try { if (Date.now() - statSync(path).atimeMs > 14 * 86400000) unlinkSync(path); } catch { /* Gone already. */ }
  }
  const pending = new Map();
  let brands = null, brandsAt = 0;
  const knownBrands = () => { if (!brands || Date.now() - brandsAt > 60000) { brands = siteBrands(catalog); brandsAt = Date.now(); } return brands; };
  async function image(url) {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:') parsed.protocol = 'https:';
    if (parsed.protocol !== 'https:' || !imageHostAllowed(parsed.hostname, knownBrands())) { diagnostics.event('http', 'image-host-refused', { host: parsed.hostname }, 'warn'); throw Error('host'); }
    const key = createHash('sha1').update(url).digest('hex');
    const path = join(imageDir, key);
    if (existsSync(path) || existsSync(path + '.type')) {
      try {
        const body = readFileSync(path), type = readFileSync(path + '.type', 'utf8');
        if (!/^image\/[a-z0-9.+-]+(?:\s*;[^\r\n]*)?$/i.test(type) || !body.length || body.length > 4e6) throw Error('cache');
        return { body, type };
      } catch {
        // Interrupted writes must be fetched again rather than failing forever.
        for (const part of [path, path + '.type']) try { unlinkSync(part); } catch { /* Missing already. */ }
      }
    }
    if (!pending.has(key)) pending.set(key, (async () => {
      // Redirects are followed here, one hop at a time, so an image host can never bounce the
      // request to this computer or the home network.
      let target = catalog?.liveURL?.(parsed.href) || parsed.href, response;
      for (let hop = 0; ; hop++) {
        if (!publicTarget(target)) { diagnostics.event('http', 'image-redirect-refused', { host: new URL(target).hostname }, 'warn'); throw Error('host'); }
        await publicAddresses(new URL(target).hostname.replace(/^\[|\]$/g, ''), resolveHost);
        response = await fetchImage(target, { headers: { 'User-Agent': UA, Referer: parsed.origin + '/' }, signal: AbortSignal.timeout(15000), redirect: 'manual', maxBytes: 4e6 });
        const next = response.status >= 300 && response.status < 400 && response.headers.get('location');
        if (!next) break;
        await response.body?.cancel().catch(() => {});
        if (hop >= 4) throw Error('image redirects');
        target = new URL(next, target).href;
      }
      const type = response.headers.get('content-type') || 'image/jpeg';
      if (!response.ok || !type.startsWith('image/')) throw Error('image ' + response.status);
      const body = await readLimited(response, 4e6);
      writeFileSync(path + '.tmp', body); writeFileSync(path + '.type.tmp', type);
      renameSync(path + '.tmp', path); renameSync(path + '.type.tmp', path + '.type');
      return { body, type };
    })().finally(() => pending.delete(key)));
    return pending.get(key);
  }
  // JSON answers are compressed when the TV accepts it (the full catalogue is several hundred KB).
  // The packed home is built once per catalogue/history version and kept compressed.
  let homeCache = { key: '', raw: null, gz: null };
  const sendHome = (req, res) => {
    const key = catalog.version + ':' + library.version + ':' + !!catalog.refreshing;
    if (homeCache.key !== key) {
      const raw = Buffer.from(JSON.stringify(packHome({ ...catalog.home(library), profileSync: status().profile || null, catalogVersion: catalog.version, libraryVersion: library.version })));
      homeCache = { key, raw, gz: gzipSync(raw) };
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) { res.setHeader('Content-Encoding', 'gzip'); res.setHeader('Vary', [...new Set(String(res.getHeader('Vary') || '').split(',').map(value => value.trim()).filter(Boolean).concat('Accept-Encoding'))].join(', ')); res.end(homeCache.gz); }
    else res.end(homeCache.raw);
  };
  const sendJSON = (req, res, value) => {
    const raw = Buffer.from(JSON.stringify(value));
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (raw.length > 2048 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) { res.setHeader('Content-Encoding', 'gzip'); res.setHeader('Vary', [...new Set(String(res.getHeader('Vary') || '').split(',').map(value => value.trim()).filter(Boolean).concat('Accept-Encoding'))].join(', ')); res.end(gzipSync(raw)); }
    else res.end(raw);
  };
  let clientErrors=0, clientWindow=Date.now();
  // A title from the query string: the catalogue's own copy when known, else just its addresses.
  // Only a public https address goes on to be downloaded; anything aimed at a private
  // network (or not a plain https link) is dropped here, before the sites' readers see it.
  const address = value => (/^https:\/\/[^\s]{4,500}$/.test(String(value || '')) ? String(value) : '');
  const publicAddress = async value => {
    const link = address(value);
    if (!link) return '';
    // A site that moved (Cuevana: cuevana3c.pro → cuevana3n.pro) keeps its saved addresses;
    // what gets checked is the address actually downloaded, on the site's current domain.
    if (await publicHttpsURL(catalog?.liveURL?.(link) || link, { resolve: resolveHost })) return link;
    diagnostics.event('http', 'private-address-refused', { host: (() => { try { return new URL(link).hostname; } catch { return ''; } })() }, 'warn');
    return '';
  };
  const versionItem = async params => {
    const link = await publicAddress(params.get('url'));
    if (!link || !catalog.connector(String(params.get('source') || ''))) return null;
    return catalog.find(link) || { source: String(params.get('source')), url: link, show: await publicAddress(params.get('show')), kind: 'dorama', title: '' };
  };
  const server = http.createServer(async (req, res) => {
    const requestedAt=Date.now();
    res.once('finish',()=>{if(res.statusCode>=400||Date.now()-requestedAt>2000)diagnostics.event('http','response',{method:req.method,action:String(req.url||'').split('?')[0].slice(0,160),status:res.statusCode,durationMs:Date.now()-requestedAt},res.statusCode>=400?'warn':'info');});
    const ip = req.socket.remoteAddress?.replace('::ffff:', '');
    if (!local(ip)) { res.writeHead(403).end(); return; }
    // «Origin: null» from another LAN address may be Holy on the TV after the router moved it:
    // the service checks that address with the webOS key (nothing is trusted here) and follows it.
    if (req.headers.origin === 'null' && ip !== currentTV()) { try { tvHint(ip); } catch { /* only a hint */ } }
    if (!hostAllowed(req)) { diagnostics.event('http', 'host-refused', { host: String(req.headers.host || '').slice(0, 80) }, 'warn'); res.writeHead(403).end(); return; }
    // Never sniffed into another type, never shown inside another site's frame.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    let url;
    try {
      try { url = new URL(req.url, 'http://holy.local'); }
      catch { throw new HttpError(400, 'invalid_url', 'La dirección de la petición no es válida.'); }
      if (!['GET', 'HEAD', 'POST', 'OPTIONS'].includes(req.method)) { res.setHeader('Allow', 'GET, HEAD, POST, OPTIONS'); throw new HttpError(405, 'method_not_allowed', 'Método no permitido.'); }
    if (/^\/(favicon\.ico|apple-touch-icon.*\.png)$/.test(url.pathname)) { res.writeHead(204).end(); return; }
    if(url.pathname==='/holy-api/profile-sync'){if(peerSync)await peerSync.handle(req,res);else res.writeHead(404).end();return;}
    const mutation = ['/holy-api/queue', '/holy-api/vote', '/holy-api/language', '/holy-api/client-error', '/holy-api/taste-profile', '/holy-api/doctor', '/holy-api/refresh', '/holy-api/resolve', '/holy-api/forget', '/holy-api/sites'].includes(url.pathname) &&
      (req.method === 'POST' || (req.method === 'OPTIONS' && req.headers['access-control-request-method'] === 'POST'));
    if (mutation && !mutationAllowed(req, server.address()?.port || port, { strict: STRICT.has(url.pathname) })) {
      diagnostics.event('http', 'origin-refused', { action: url.pathname, origin: String(req.headers.origin || req.headers.referer || 'sin origen').slice(0, 120) }, 'warn');
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' }).end('{"ok":false,"error":"origen no permitido"}');
      return;
    }
    // Answers can be read by pages of this network and by the TV's packaged home (file://, a
    // «null» origin believed only from the TV); no other website may read them.
    const reader = readOrigin(req);
    if (reader) { res.setHeader('Access-Control-Allow-Origin', reader); if (reader !== '*') res.setHeader('Vary', 'Origin'); }
    if (req.method === 'OPTIONS') { res.writeHead(204, reader ? { 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' } : {}).end(); return; }
      if (url.pathname === '/holy-api/home') {
        res.setHeader('Cache-Control', 'no-store');
        // ?v=2: packed (current screens); without it, the plain rows older installed screens expect.
        if (url.searchParams.get('v') === '2') sendHome(req, res);
        else sendJSON(req, res, { ...catalog.home(library), profileSync: status().profile || null, catalogVersion: catalog.version, libraryVersion: library.version });
      } else if (url.pathname === '/holy-api/search') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        const source = url.searchParams.get('source') || '';
        const query = url.searchParams.get('q') || '';
        const started = Date.now();
        if (source === 'local') { res.end(JSON.stringify({ source, ms: 0, items: library.scored(catalog.searchLocal(query)) })); return; }
        const items = await catalog.search(source, query).catch(error => ({ error: error.message }));
        res.end(JSON.stringify(Array.isArray(items) ? { source, ms: Date.now() - started, items: library.scored(items) } : { source, ms: Date.now() - started, items: [], error: items.error }));
      } else if (url.pathname === '/holy-api/episodes') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        const show = await publicAddress(url.searchParams.get('show'));
        const seasons = show ? await catalog.episodes(url.searchParams.get('source') || '', show).catch(error => ({ error: error.message })) : [];
        // Where the owner is in this series (its «Continuar viendo» entry): the list marks the
        // episode in progress, the ones before it and the one that comes next.
        const entry = show && library.get?.(url.searchParams.get('show'));
        const progress = entry ? { url: entry.url, episode: Number(entry.episode) || null, t: Math.round(entry.t || 0), duration: Math.round(entry.duration || 0), finished: !!entry.finished } : null;
        res.end(JSON.stringify(Array.isArray(seasons) ? { seasons, progress } : { seasons: [], error: seasons.error }));
      } else if (url.pathname === '/holy-api/queue' && req.method === 'POST') {
        const { item } = await body(req);
        if (!await publicAddress(item?.url) || !catalog.connector(String(item?.source || ''))) throw Error('Título no válido.');
        sendJSON(req, res, { ok: true, queued: library.toggleQueue(item), libraryVersion: library.version });
      } else if (url.pathname === '/holy-api/versions') {
        // The versions (audio / subtitles) a title offers and the one remembered for its series.
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        const item = await versionItem(url.searchParams);
        const versions = item ? await catalog.versionsOf(item).catch(() => []) : [];
        res.end(JSON.stringify({ versions, remembered: item ? library.languageOf(item) : null }));
      } else if (url.pathname === '/holy-api/language' && req.method === 'POST') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        const { item: sent, version } = await body(req);
        const item = await versionItem(new URLSearchParams({ source: sent?.source || '', url: sent?.url || '', show: sent?.show || '' }));
        if (!item) throw Error('Esa serie no tiene una dirección válida.');
        const kind = ['dub', 'sub', 'orig'].includes(version?.kind) ? version.kind : null;
        const saved = library.setLanguage(item, version && kind && version.id ? { id: String(version.id), kind, label: String(version.label || '') } : null);
        res.end(JSON.stringify({ ok: true, remembered: saved, libraryVersion: library.version }));
      } else if (url.pathname === '/holy-api/resolve' && req.method === 'POST') {
        // Plays a title from a plain browser tab (the web page, no TV/CDP involved): the same
        // site/version chain the TV tries, in one pass, ending in the resolved player address
        // for the client to open itself. Marks it started, same as the TV does.
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        const { item: sent, version, kind } = await body(req);
        const link = await publicAddress(sent?.url);
        const connector = link && catalog.connector(String(sent?.source || ''));
        if (!link || !connector) { res.end(JSON.stringify({ ok: false, error: 'Título no válido.' })); return; }
        const item = { ...catalog.find(link), source: String(sent.source), url: link, show: await publicAddress(sent.show), kind: String(sent.kind || 'movie').slice(0, 20),
          title: String(sent.title || '').slice(0, 200), subtitle: String(sent.subtitle || '').slice(0, 200), poster: address(sent.poster), backdrop: address(sent.backdrop),
          episode: Number.isFinite(Number(sent.episode)) ? Number(sent.episode) : null,
          genres: Array.isArray(sent.genres) ? sent.genres.filter(name => typeof name === 'string').slice(0, 8) : [] };
        const askedKind = ['dub', 'sub', 'orig'].includes(kind) ? kind : undefined;
        const found = await catalog.resolvePlayable(item, { version: version ? String(version) : undefined, kind: askedKind }).catch(error => ({ failed: error.message }));
        if (!found || found.failed) { res.end(JSON.stringify({ ok: false, error: found?.failed || 'No se encontró un reproductor para este título en tus sitios.' })); return; }
        const progress=playback.begin(found.item);
        // A target may carry its own in-page address (YouTube's embed player) for this page;
        // `embed: ''` means the uploader forbids embedding, so it opens in a tab like below.
        res.end(JSON.stringify({ ok: true, url: found.target.embed || found.target.url, playback:progress, versions: found.target.versions || [], version: found.target.version || '', versionKind: found.target.versionKind || '',
          matched: found.target.matched !== false, site: catalog.connector(found.item.source)?.name || found.item.source,
          // The site needs a Referer from its own address to start the video; a sandboxed iframe
          // from this page cannot fake that (only the TV's CDP navigation can), so the web page
          // opens it in a new tab instead of trying to embed it.
          needsReferrer: !!found.target.referrer || found.target.embed === '' }));
      } else if(url.pathname==='/holy-api/progress'&&req.method==='POST'){
        try{const token=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization||'')?.[1]||'';const result=playback.update(token,await body(req,2048));sendJSON(req,res,result);}
        catch(error){res.writeHead(error.status||400,{'Content-Type':'application/json'}).end(JSON.stringify({ok:false,error:error.message}));}
      } else if (url.pathname === '/holy-api/forget' && req.method === 'POST') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        const { key } = await body(req);
        library.remove(String(key || ''));
        res.end(JSON.stringify({ ok: true, libraryVersion: library.version }));
      } else if (url.pathname === '/holy-api/taste') {
        res.setHeader('Cache-Control', 'no-store');
        sendJSON(req, res, catalog.calibration(library));
      } else if (url.pathname === '/holy-api/client-error' && req.method === 'POST') {
        if(Date.now()-clientWindow>60000){clientWindow=Date.now();clientErrors=0;}
        if(++clientErrors>30){res.writeHead(429).end();return;}
        const detail=await body(req,4096);
        diagnostics.event('ui','client-error',{phase:String(detail.phase||'').slice(0,40),error:String(detail.error||'').slice(0,1600)},'error');
        res.end('{"ok":true}');
      } else if (url.pathname === '/holy-api/taste-profile') {
        res.setHeader('Cache-Control', 'no-store');
        if (req.method === 'POST') {
          library.mergeTastes(await body(req, 512 * 1024));
          sendJSON(req, res, { ok: true, taste: library.summary(), libraryVersion: library.version });
        } else if (req.method === 'GET') {
          res.setHeader('Content-Disposition', 'attachment; filename="holy-gustos.json"');
          sendJSON(req, res, library.exportTastes());
        } else res.writeHead(405).end();
      } else if (url.pathname === '/holy-api/vote' && req.method === 'POST') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        const { item, vote, pref, dismiss } = await body(req);
        let value = 0;
        if (vote === 'reset') library.clearVotes();
        else if (pref) value = library.prefer(pref.type, pref.name, [1, -1].includes(pref.value) ? pref.value : 0);
        else if (dismiss) library.dismissRating(dismiss);
        else value = library.vote(item, [2, 1, -1].includes(vote) ? vote : 0);
        res.end(JSON.stringify({ ok: true, vote: value, taste: library.summary(), libraryVersion: library.version }));
      } else if (url.pathname === '/holy-api/health') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ ok: true, uptime: Math.round((Date.now() - started) / 1000), catalog: { updatedAt: catalog.updatedAt, items: catalog.items.length, refreshing: !!catalog.refreshing },
          library: { entries: library.entries.length, votes: library.votes.length }, sources: catalog.sources(), ...status() }));
      } else if (url.pathname === '/holy-api/doctor' && doctor) {
        // GET looks, POST «prescribes» the safe fixes (reconnect, refresh, restart…).
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify(req.method === 'POST' ? { ...(await doctor.prescribe()), report: await doctor.diagnose() } : await doctor.diagnose()));
      } else if (url.pathname === '/holy-sites/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(SITES_PAGE);
      } else if (url.pathname === '/holy-api/sites' && catalog.sites) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        const list = () => ({ sites: catalog.sources().map(source => { const connector = catalog.connector(source.id); return { ...source, site: catalog.sites.currentSite(connector), original: connector.site, moved: !!catalog.sites.moved[source.id] }; }), pending: catalog.sites.pending() });
        if (req.method !== 'POST') { res.end(JSON.stringify(list())); return; }
        // Changing where Holy reads from is for this computer only, not other devices on the Wi-Fi.
        if (!loopback(req.socket.remoteAddress?.replace('::ffff:', ''))) { res.writeHead(403).end('{"ok":false,"error":"Solo desde esta computadora."}'); return; }
        const { action, id, url: address, name } = await body(req);
        try {
          if (action === 'check') { res.end(JSON.stringify(await checkSite(address))); return; }
          if (action === 'move' || action === 'reset') {
            if (action === 'move') catalog.sites.move(id, address); else catalog.sites.reset(id);
            diagnostics.event('catalog', 'site-address', { source: id, host: address || 'original' }, 'warn');
            catalog.refresh().catch(() => {});
          } else if (action === 'add') catalog.sites.add(address, name);
          else if (action === 'remove') catalog.sites.remove(address);
          else throw Error('Acción desconocida.');
          res.end(JSON.stringify({ ok: true, ...list() }));
        } catch (error) { res.writeHead(400).end(JSON.stringify({ ok: false, error: error.message })); }
      } else if (url.pathname === '/holy-api/refresh' && req.method === 'POST') {
        catalog.refresh().catch(() => {});
        res.end('{"ok":true}');
      } else if (url.pathname === '/holy-api/img') {
        const { body, type } = await image(sizedImage(url.searchParams.get('u') || '', url.searchParams.get('w')));
        // «sandbox» keeps a script inside a hostile SVG from running if someone opens the picture itself.
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=604800, immutable', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" }).end(body);
      } else if (url.pathname.startsWith(HOME_PATH)) {
        // `root` may follow the newest Holy screen (this build or the TV's; see home-version.mjs).
        const base = resolve(typeof root === 'function' ? root() : root);
        const path = safePath(base, url.pathname.slice(HOME_PATH.length) || 'index.html');
        if (!path) { res.writeHead(403).end(); return; }
        res.setHeader('Content-Type', TYPES[extname(path)] || 'application/octet-stream');
        // Hashed bundles never change; index.html is revalidated so a new build shows at once.
        res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-store');
        res.end(readFileSync(path));
      } else if (webRoot && existsSync(resolve(webRoot))) {
        // The same catalogue as a page for any device on the LAN (phone, laptop…), at the
        // server's own root; the TV's packaged app keeps its separate address above untouched.
        const base = resolve(webRoot);
        const path = safePath(base, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
        if (!path) { res.writeHead(403).end(); return; }
        res.setHeader('Content-Type', TYPES[extname(path)] || 'application/octet-stream');
        res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-store');
        res.end(readFileSync(path));
      } else res.writeHead(404).end();
    } catch (error) {
      // Images: which site's picture failed, so a broken image host can be told apart from a slow one.
      const imageHost = url?.pathname === '/holy-api/img' ? (() => { try { return new URL(url.searchParams.get('u') || '').hostname; } catch { return ''; } })() : '';
      diagnostics.event('http','request-error',{error,action:url?.pathname || 'invalid-url',...(imageHost?{host:imageHost}:{})},'error');
      const code = error instanceof HttpError ? error.status : error.message === 'host' ? 403 : ['json', 'body'].includes(error.message) || /dirección válida|gusto no es válido|archivo de gustos no es compatible/.test(error.message) ? 400 : 404;
      if (!res.headersSent) res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: false, error: error instanceof HttpError || code === 400 ? error.message : 'no disponible', ...(error instanceof HttpError ? { code: error.code } : {}) }));
      else res.end();
    }
  });
  server.on('error', error => log(`Holy: el servidor no pudo abrir el puerto ${port}: ${error.message}`));
  server.listen(port, '0.0.0.0', () => log(`Holy: servidor en el puerto ${port}`));
  return server;
}
