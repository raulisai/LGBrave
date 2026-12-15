// Stable checkpoint (releases/estable-<versión>/): the exact IPKs installed on the TV, their
// SHA256 and the git tag of the service code. `verify` checks the files; `install` puts both
// apps back on the TV with the webOS CLI (run it from a normal terminal, not from a Store app).
//   node scripts/stable-release.mjs verify [carpeta]
//   node scripts/stable-release.mjs install [carpeta]
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const STABLE = 'releases/estable-0.9.36';

export function verifyRelease(folder = join(root, STABLE)) {
  const sums = join(folder, 'SHA256SUMS');
  if (!existsSync(sums)) throw Error(`Falta ${sums}`);
  const listed = readFileSync(sums, 'utf8').trim().split(/\r?\n/).map(line => line.match(/^([a-f0-9]{64})\s+\*?(.+)$/)).filter(Boolean);
  const ipks = readdirSync(folder).filter(name => name.endsWith('.ipk')).sort();
  if (!listed.length || listed.length !== ipks.length) throw Error('SHA256SUMS no coincide con los IPK de la carpeta.');
  return listed.map(([, hash, name]) => {
    const actual = createHash('sha256').update(readFileSync(join(folder, name))).digest('hex');
    if (actual !== hash) throw Error(`${name}: SHA256 distinto (${actual.slice(0, 12)}… en vez de ${hash.slice(0, 12)}…)`);
    return {name, hash};
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command = 'verify', folderArg] = process.argv.slice(2);
  const folder = folderArg ? join(process.cwd(), folderArg) : join(root, STABLE);
  const files = verifyRelease(folder);
  for (const {name, hash} of files) console.log(`correcto  ${name}  ${hash.slice(0, 16)}…`);
  if (command === 'install') {
    const {config} = await import('./desktop-config.mjs');
    const device = config().device || 'lg-lab';
    for (const {name} of files) {
      console.log(`Instalando ${name} en ${device}…`);
      const result = spawnSync('npx', ['--no-install', 'ares-install', '--device', device, join(folder, name)], {stdio: 'inherit', shell: process.platform === 'win32', cwd: root});
      if (result.status !== 0) { console.error(`No se pudo instalar ${name}.`); process.exit(1); }
    }
    console.log('Listo. Abre Holy con el control.');
  } else if (command !== 'verify') { console.error('Uso: verify | install [carpeta]'); process.exit(2); }
}
