import { decode, item } from './sources.mjs';

// One Pace (onepace.net): One Piece re-edited by fans to follow the manga, without filler.
// Its «Ver» page is a Next.js page whose data (every arc and part, with the languages each
// part has) travels inside the page as React Server Component chunks. Each part's own link
// (/go/<part>?lang=…&type=sub|dub&res=…) redirects to a pixeldrain page whose file is an MP4,
// played directly from pixeldrain's file address (a plain <video>, no third-party player).
// One show, «One Pace», with one season per arc and parts numbered across the whole story,
// so «Siguiente» goes on into the next arc. Parts are never swapped for a regular One Piece
// episode with the same number (`noCopies`): the numbering is One Pace's own.
export const SITE = 'https://onepace.net/';
export const WATCH = SITE + 'es-419/watch';
export const SHOW = WATCH;
const SLUG = /^[a-z0-9][a-z0-9-]{1,120}$/;
const absolute = path => (/^\/[\w./-]+\.(?:jpe?g|png|webp)$/.test(path || '') ? SITE + path.slice(1) : '');
const defined = value => (value === '$undefined' || value == null ? '' : value);
// onepace.net sometimes refuses a burst of requests for a moment (403 at the end of a part,
// 09/12): a refused or failed read is asked again after a short wait before giving up.
export const RETRY_WAITS = [1500, 4000];
const TRANSIENT = /respondió (403|408|425|429|5\d\d)\b|timeout|tardó|aborted|ECONNRESET|fetch failed/i;
async function patient(load, url, options, waits = RETRY_WAITS) {
  for (let attempt = 0; ; attempt++) {
    try { return await load(url, options); } catch (error) {
      if (attempt >= waits.length || !TRANSIENT.test(error?.message || '')) throw error;
      await new Promise(resolve => setTimeout(resolve, waits[attempt]));
    }
  }
}

// The page's data: concatenated `self.__next_f.push([1,"…"])` strings, one «id:JSON» row per line.
export function flightRows(html) {
  let flight = '';
  for (const match of String(html).matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try { flight += JSON.parse(match[1]); } catch { /* A broken chunk is skipped. */ }
  }
  const rows = [];
  for (const line of flight.split('\n')) {
    const match = /^[0-9a-f]+:([A-Z]*)([[{][\s\S]*)$/.exec(line);
    if (!match) continue;
    try { rows.push(JSON.parse(match[2])); } catch { /* Not JSON (text or module rows). */ }
  }
  return rows;
}

// Every arc in story order, each with its released parts and the Spanish versions each has.
export function parseArcs(html) {
  const arcs = [], seen = new Set();
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.parts) && Array.isArray(node.playlistGroups) && SLUG.test(node.slug || '')) {
      if (!seen.has(node.slug)) { seen.add(node.slug); arcs.push(node); }
      return;
    }
    for (const value of Object.values(node)) walk(value);
  };
  for (const row of flightRows(html)) walk(row);
  let number = 0;
  return arcs.map(arc => {
    const backdrop = absolute(arc.backdrops?.[0]?.src);
    const parts = (arc.parts || []).filter(part => SLUG.test(part?.slug || '')).map(part => {
      const groups = (part.fileGroups || []).filter(group => !defined(group.cut));
      const sub = groups.some(group => group.sub === 'es-419'), dub = groups.some(group => group.dub === 'es-419');
      return {
        slug: part.slug, number: ++number, part: Number(part.part) || 0, special: !!part.special,
        title: decode(defined(part.title)), overview: decode(defined(part.description)), duration: defined(part.duration),
        still: absolute(part.stills?.[0]?.src) || backdrop, sub, dub
      };
    });
    return { slug: arc.slug, title: decode(defined(arc.title)), overview: decode(defined(arc.description)), backdrop, special: !!arc.special, parts };
  }).filter(arc => arc.parts.length);
}

export const partURL = slug => SITE + 'go/' + slug;
const partSlug = url => { const match = /^https:\/\/onepace\.net\/go\/([a-z0-9-]+)$/.exec(String(url || '')); return match && SLUG.test(match[1]) ? match[1] : ''; };
// «Arabasta 03 · title»; an arc of a single part (a special) is just its name.
const label = (arc, part) => (arc.parts.length === 1 ? arc.title : `${arc.title}${part.part ? ' ' + String(part.part).padStart(2, '0') : ''}${part.title ? ' · ' + part.title : ''}`) + (part.sub || part.dub ? '' : ' (subtítulos en inglés)');
// An arc longer than 60 parts (Wano) in even blocks named by its own part numbers, not the
// running number (the catalogue would otherwise cut it at 50 and name it «345–394»).
function blocks(arc) {
  const size = Math.ceil(arc.parts.length / Math.ceil(arc.parts.length / 50));
  const out = [];
  for (let index = 0; index < arc.parts.length; index += size) {
    const chunk = arc.parts.slice(index, index + size);
    out.push({ arc, parts: chunk, title: arc.parts.length > 60 ? `${arc.title} · partes ${chunk[0].part || index + 1}–${chunk.at(-1).part || index + chunk.length}` : arc.title });
  }
  return out;
}

const OVERVIEW = 'One Piece reeditado por fans para seguir el ritmo del manga: sin relleno, con escenas corregidas. Cada arco es una temporada; si una parte aún no tiene versión en español, se muestra con subtítulos en inglés.';
const GENRES = ['Acción', 'Aventura', 'Comedia', 'Animación'];

// Read pages are kept for a few minutes: the episode list, versions and next part share one read
// of the 5 MB page instead of one each.
let memo = { at: 0, arcs: null, pending: null };
async function arcsFrom(load, fresh = false) {
  if (!fresh && memo.arcs && Date.now() - memo.at < 15 * 60000) return memo.arcs;
  memo.pending ||= patient(load, WATCH, { timeout: 20000 }, onepace.retryWaits).then(html => {
    const arcs = parseArcs(html);
    if (!arcs.length) throw Error('One Pace cambió su página: no se encontraron arcos.');
    memo = { at: Date.now(), arcs, pending: null };
    return arcs;
  }).finally(() => { memo.pending = null; });
  return memo.pending;
}
export function forgetOnePace() { memo = { at: 0, arcs: null, pending: null }; }

function showItem(arcs) {
  const first = arcs[0], parts = arcs.reduce((sum, arc) => sum + arc.parts.length, 0);
  return item({
    source: 'onepace', kind: 'anime', url: SHOW, show: SHOW, isShow: true, title: 'One Pace', subtitle: `One Piece sin relleno · ${arcs.length} arcos, ${parts} partes`,
    badge: 'Serie', language: 'Subtitulado', poster: first?.backdrop || '', backdrop: first?.backdrop || '', genres: GENRES, overview: OVERVIEW, country: 'Japón', year: '2013'
  });
}

export const onepace = {
  id: 'onepace', name: 'One Pace', site: SITE, language: 'Subtitulado', noCopies: true, directFiles: true, retryWaits: RETRY_WAITS,
  detailURL: () => SHOW,
  // The catalogue gets the show itself; its arcs and parts are its seasons.
  async home(load) { return [showItem(await arcsFrom(load, true))]; },
  parseHome(html) { const arcs = parseArcs(html); return arcs.length ? [showItem(arcs)] : []; },
  // Only the show: «one piece», «one pace», «luffy» or «sin relleno» find it.
  async search(query, load) {
    const key = String(query || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    if (!/one\s*p[ai]e?ce|\bluffy\b|sin relleno|onepace/.test(key)) return [];
    return [showItem(await arcsFrom(load))];
  },
  async detail(entry, load) {
    const arcs = await arcsFrom(load).catch(() => []);
    const slug = partSlug(entry.url);
    const part = slug && arcs.flatMap(arc => arc.parts).find(candidate => candidate.slug === slug);
    return { genres: GENRES, overview: part?.overview || OVERVIEW, poster: arcs[0]?.backdrop || '', backdrop: part?.still || arcs[0]?.backdrop || '', show: SHOW, country: 'Japón', studios: ['Toei Animation'] };
  },
  async episodes(show, load) {
    if (show !== SHOW) return [];
    return (await arcsFrom(load)).flatMap(blocks).map(({ arc, parts, title }) => ({
      title: title + (parts.every(part => !part.sub && !part.dub) ? ' · subtítulos en inglés' : ''),
      episodes: parts.map(part => ({ url: partURL(part.slug), episode: part.number, label: label(arc, part), still: part.still,
        ...(part.overview ? { overview: part.overview.slice(0, 320) } : {}) }))
    }));
  },
  // The versions this part has: Spanish subtitles (Japanese audio) and Latin dub when One Pace
  // made them; otherwise its English-subtitled release. Each is a pixeldrain MP4.
  async versions(entry, load) {
    // The show itself, opened directly, starts at its first part.
    const slug = entry.url === SHOW ? '' : partSlug(entry.url);
    if (!slug && entry.url !== SHOW) throw Error('Parte de One Pace no válida.');
    const parts = (await arcsFrom(load)).flatMap(arc => arc.parts);
    const part = slug ? parts.find(candidate => candidate.slug === slug) : parts[0];
    if (!part) throw Error('One Pace ya no tiene esta parte.');
    const wanted = [
      ...(part.sub ? [{ id: 'sub', label: 'Japonés · subtítulos en español', kind: 'sub', lang: 'es-419', type: 'sub' }] : []),
      ...(part.dub ? [{ id: 'dub', label: 'Español latino', kind: 'dub', lang: 'es-419', type: 'dub' }] : []),
      ...(part.sub || part.dub ? [] : [{ id: 'en', label: 'Japonés · subtítulos en inglés', kind: 'sub', lang: 'en', type: 'sub' }])
    ];
    let failure = null;
    const versions = (await Promise.all(wanted.map(async version => {
      const target = await fileTarget(part.slug, version, load).catch(error => { failure = error; return null; });
      return target && { id: version.id, label: version.label, kind: version.kind, target };
    }))).filter(Boolean);
    // Nothing found because the site did not answer: say so (a changed page just finds nothing).
    if (!versions.length && failure) throw failure;
    return versions;
  },
  async resolve(entry, load) { return (await this.versions(entry, load))[0]?.target || null; }
};

// One version's file: the part's own link at 1080p, then 720p, read from pixeldrain's page.
// The TV opens the file address itself (pixeldrain's own page carries adverts, so it is not offered).
async function fileTarget(slug, { lang, type }, load) {
  let failure = null;
  for (const res of [1080, 720]) {
    const page = await patient(load, `${SITE}go/${slug}?lang=${lang}&type=${type}&res=${res}`, { timeout: 12000 }, onepace.retryWaits).catch(error => { failure = error; return ''; });
    const id = pixeldrainId(page);
    if (id) return { url: `https://pixeldrain.net/api/file/${id}`, referrer: SITE, alternatives: [] };
  }
  if (failure) throw failure;
  return null;
}
// pixeldrain's page names its file in `viewer_data`; only an MP4 is accepted (the TV plays MP4).
export function pixeldrainId(html) {
  const data = /viewer_data\s*=\s*(\{[\s\S]*?\});?\s*(?:<\/script>|window\.)/.exec(String(html || ''))?.[1];
  let file = null;
  try { file = JSON.parse(data)?.api_response; } catch { /* Read the fields below. */ }
  const id = file?.id || /"api_response":\{"id":"([A-Za-z0-9]{6,16})"/.exec(String(html || ''))?.[1];
  const mime = file?.mime_type || /"mime_type":"([^"]+)"/.exec(String(html || ''))?.[1] || '';
  return id && /^[A-Za-z0-9]{6,16}$/.test(id) && (!mime || mime === 'video/mp4') ? id : '';
}
