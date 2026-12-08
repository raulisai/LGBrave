// Every name a film goes by, so its copy is found on a site that titles it otherwise: «Gladiator» is
// Cuevana's «Gladiador», «Todo en todas partes al mismo tiempo» is RePelisHD's «Todo a la vez en
// todas partes». Wikidata keeps the Spanish (Spain and Latin America), English and shared names of
// each film; the work is the one with that name and the same year (or the IMDb id, when known).
// Kept for a month in `.local/holy-film-names.json`; a film not found is asked again after a week.
// Only films: series and anime are matched by their episodes.
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

const UA = 'HolyLab/0.9 (personal TV catalogue; github.com/raulisai/LGBrave)';
const DAY = 86400000;
const KEEP = 30 * DAY, RETRY = 7 * DAY;
export const plainName = value => String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' y ').replace(/[^a-z0-9]+/g, ' ').trim();
const yearOf = item => Number(String(item?.year || '').slice(0, 4)) || 0;
const literal = value => '"' + String(value).replace(/["\\\n\r]/g, ' ').trim() + '"';

export class FilmNames {
  constructor({ file = '.local/holy-film-names.json', fetch: get = fetch, now = Date.now, timeout = 8000 } = {}) {
    Object.assign(this, { file, get, now, timeout });
    let data = {};
    try { if (file && existsSync(file)) data = JSON.parse(readFileSync(file, 'utf8')); } catch { data = {}; }
    this.data = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    this.pending = new Map();
  }
  static key(item) { return plainName(item?.title) + '|' + yearOf(item); }
  // The film's other names (plain, without its own), [] when unknown. Never throws.
  async of(item) {
    if (item?.kind !== 'movie' || !plainName(item.title)) return [];
    const key = FilmNames.key(item), saved = this.data[key];
    if (saved && this.now() - (saved.at || 0) < (saved.names.length ? KEEP : RETRY)) return saved.names;
    if (!this.pending.has(key)) this.pending.set(key, this.ask(item).then(names => {
      this.data[key] = { at: this.now(), names };
      this.save();
      return names;
    }).catch(() => saved?.names || []).finally(() => this.pending.delete(key)));
    return this.pending.get(key);
  }
  async ask(item) {
    const title = String(item.title).trim(), year = yearOf(item);
    const labels = [...new Set([title, title.split(/\s+\(/)[0], ...(item.original ? [item.original] : [])])].filter(name => name.length >= 2 && name.length <= 120);
    const query = `SELECT ?work (MIN(YEAR(?date)) AS ?first) (GROUP_CONCAT(DISTINCT ?name; separator="|") AS ?names) WHERE {
      ${item.imdb ? `{ ?work wdt:P345 ${literal(item.imdb)} } UNION ` : ''}{ VALUES ?label { ${labels.flatMap(label => ['es', 'es-419', 'en', 'mul'].map(lang => literal(label) + '@' + lang)).join(' ')} } ?work rdfs:label|skos:altLabel ?label }
      ?work wdt:P31/wdt:P279* wd:Q11424 . OPTIONAL { ?work wdt:P577 ?date }
      ?work rdfs:label|skos:altLabel ?name . FILTER(LANG(?name) IN ("es", "es-419", "en", "mul"))
    } GROUP BY ?work`;
    const response = await this.get('https://query.wikidata.org/sparql', { method: 'POST', body: 'query=' + encodeURIComponent(query), signal: AbortSignal.timeout(this.timeout),
      headers: { 'User-Agent': UA, Accept: 'application/sparql-results+json', 'Content-Type': 'application/x-www-form-urlencoded' } });
    if (!response.ok) throw Error('wikidata ' + response.status);
    const works = ((await response.json()).results?.bindings || []).map(row => ({ year: Number(row.first?.value) || 0, names: String(row.names?.value || '').split('|') }));
    // The same year (one off when it is the only one): two films of that name and no year tell nothing.
    const fits = works.filter(work => year && work.year && Math.abs(work.year - year) <= 1);
    const work = fits.find(entry => entry.year === year) || (fits.length === 1 ? fits[0] : null) || (!year && works.length === 1 ? works[0] : null);
    const own = plainName(title);
    return work ? [...new Set(work.names.map(plainName))].filter(name => name.length >= 2 && name !== own).slice(0, 12) : [];
  }
  save() {
    if (!this.file) return;
    const entries = Object.entries(this.data).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 3000);
    this.data = Object.fromEntries(entries);
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file + '.tmp', JSON.stringify(this.data));
      renameSync(this.file + '.tmp', this.file);
    } catch { /* Asked again next time. */ }
  }
}
