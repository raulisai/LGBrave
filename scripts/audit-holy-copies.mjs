// `npm run holy:copies [cuántas]`: checks, against the real sites, that Holy finds every copy of the owner's
// films on the other sites and never takes a different film for it (the 02/12 case: Iron Man of 2008
// relayed to the animated «Iron Man: El invencible» of 2007). For each film of the library (what the
// owner watched or rated) and of the catalogue, it asks every site exactly as the relay does
// (`Catalog.elsewhere`) and also reads the raw search results, then reports:
//   wrong:  a copy accepted with another year or another main title (a different film);
//   missed: a search result with the same main title, or another of the film's names (Wikidata), and
//           the same year, that was not accepted.
// Reads copies of the local files; only search pages of the sites are fetched. No TV.
import { readFileSync, writeFileSync, mkdtempSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Catalog, KIND_SITES } from './holy/catalog.mjs';
import { FilmNames } from './holy/film-names.mjs';

const plain = value => String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' y ').replace(/[^a-z0-9]+/g, ' ').trim();
const main = value => plain(String(value || '').split(/[:(]|\s[-–]\s/)[0]);
const year = item => Number(String(item?.year || '').slice(0, 4)) || 0;

export function judge(film, accepted, results, names = []) {
  // Wrong: two years apart, or another title (not one of its names) whose main title or year differs
  // («Iron Man: El invencible» of 2007 for «Iron Man» of 2008).
  const other = copy => plain(copy.title) !== plain(film.title) && !names.includes(plain(copy.title));
  const wrong = accepted.filter(copy => (year(film) && year(copy) && Math.abs(year(copy) - year(film)) > 1) || (other(copy) && (main(copy.title) !== main(film.title) || (year(film) && year(copy) && year(copy) !== year(film)))));
  const urls = new Set(accepted.map(copy => copy.url));
  const missed = results.filter(result => result.kind === 'movie' && !result.isShow && !urls.has(result.url) && result.url !== film.url &&
    year(result) && year(result) === year(film) && (main(result.title) === main(film.title) || plain(result.title) === plain(film.title) || names.includes(plain(result.title))));
  return { wrong, missed };
}

if (/[\\/]audit-holy-copies\.mjs$/.test(process.argv[1] || '')) {
  const limit = Number(process.argv[2]) || 80;
  const copy = mkdtempSync(join(tmpdir(), 'holy-copies-'));
  copyFileSync('.local/holy-catalog.json', join(copy, 'c.json'));
  if (existsSync('.local/holy-details.json')) copyFileSync('.local/holy-details.json', join(copy, 'd.json'));
  const catalog = new Catalog({ file: join(copy, 'c.json'), detailsFile: join(copy, 'd.json'), knownLists: null, credits: null, names: new FilmNames() });
  const library = JSON.parse(readFileSync('.local/holy-library.json', 'utf8'));
  const sites = new Set(KIND_SITES.movie);
  // The owner's films first, then the catalogue's newest; one per title and year.
  const films = [...new Map([...library.entries || [], ...library.votes || []].filter(item => item.kind === 'movie' && sites.has(item.source)).concat(catalog.items.filter(item => item.kind === 'movie' && !item.isShow && sites.has(item.source)))
    .map(item => [plain(item.title) + '|' + year(item), item])).values()].slice(0, limit);
  const report = [];
  let next = 0;
  await Promise.all(Array.from({ length: 2 }, async () => {
    while (next < films.length) {
      const film = films[next++];
      const accepted = await catalog.elsewhere(film, new Set([film.source])).catch(() => []);
      const query = String(film.title || '').split(/[:(]/)[0].trim().slice(0, 40);
      const results = (await Promise.all([...sites].filter(id => id !== film.source).map(id => catalog.search(id, query).catch(() => [])))).flat();
      const { wrong, missed } = judge(film, accepted, results, await catalog.names.of(catalog.withId(film)).catch(() => []));
      report.push({ title: film.title, year: film.year || '', source: film.source, accepted: accepted.map(item => `${item.title} (${item.year || '?'}) ${item.source}`), wrong: wrong.map(item => `${item.title} (${item.year || '?'}) ${item.source}`), missed: missed.map(item => `${item.title} (${item.year || '?'}) ${item.source}`) });
      process.stdout.write('.');
    }
  }));
  rmSync(copy, { recursive: true, force: true });
  console.log('');
  for (const row of report.filter(row => row.wrong.length || row.missed.length)) console.log(`${row.title} (${row.year}) ${row.source}\n   aceptadas: ${row.accepted.join(' | ') || '—'}\n   equivocadas: ${row.wrong.join(' | ') || '—'}\n   no vistas: ${row.missed.join(' | ') || '—'}`);
  const count = key => report.filter(row => row[key].length).length;
  console.log(`\n${report.length} películas revisadas · con copia en otro sitio: ${report.filter(row => row.accepted.length).length} · copias equivocadas: ${count('wrong')} · copias no vistas: ${count('missed')}`);
  writeFileSync('.local/holy-copies-audit.json', JSON.stringify(report, null, 2));
}
