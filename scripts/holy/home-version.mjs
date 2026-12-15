// Which Holy screen this computer serves at /holy/. The TV returns there after every video, so an
// older computer (Windows 0.9.29 while the Mac installed 0.9.31) used to put the TV back on its
// older screen and hide newer features («Mi cola»). The newest copy wins: this computer's own
// build, or the one installed on the TV, copied read-only over SFTP. No install, no TV writes.
import {existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

export const TV_HOLY_DIR = '/media/developer/apps/usr/palm/applications/com.lgapp.holy';
export const HOME_LIMITS = {files: 200, bytes: 8 * 1024 * 1024, depth: 4};
const VERSION = /^\d{1,4}(\.\d{1,5}){1,3}$/;
const NAME = /^[\w.@-]{1,120}$/;

// Report the built interface, never a package.json edited before compilation.
export function builtHomeVersion(root) {
  try {
    const info=JSON.parse(readFileSync(join(root,'appinfo.json'),'utf8'));
    if(info.id!=='com.lgapp.holy'||!VERSION.test(String(info.version||'')))return '';
    const html=readFileSync(join(root,'index.html'),'utf8');
    for(const [,asset] of html.matchAll(/(?:src|href)=["'](?:\.\/|\/holy\/)?(assets\/[\w.-]+)["']/g))if(!existsSync(join(root,asset)))return '';
    return String(info.version);
  }catch{return '';}
}

// Re-evaluate on every root/status read: builds and IPK reinstalls can happen
// while the background process stays alive for days.
export function createHomeSelection({localRoot,cacheDir}) {
  let tv='';
  const selection=()=>{
    const local=builtHomeVersion(localRoot);
    const cached=cacheDir?cachedTVHome(cacheDir,local):null;
    return {root:cached?.root||localRoot,info:{local,tv,served:cached?.version||local,adopted:!!cached}};
  };
  return {root:()=>selection().root,info:()=>selection().info,observeTV(version){if(VERSION.test(String(version||'')))tv=String(version);}};
}

export function compareVersions(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let index = 0; index < Math.max(x.length, y.length); index++) {
    const difference = (x[index] || 0) - (y[index] || 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}
export const isNewer = (candidate, current) => VERSION.test(String(candidate || '')) && (!VERSION.test(String(current || '')) || compareVersions(candidate, current) > 0);

// The newest copy already taken from the TV, when it beats this computer's build.
export function cachedTVHome(dir, local) {
  if (!existsSync(dir)) return null;
  const best = readdirSync(dir).filter(name => VERSION.test(name) && builtHomeVersion(join(dir,name))===name)
    .sort(compareVersions).at(-1);
  return best && isNewer(best, local) ? {version: best, root: join(dir, best)} : null;
}

const call = (sftp, method, ...args) => new Promise((resolve, reject) => sftp[method](...args, (error, value) => error ? reject(error) : resolve(value)));
const directory = entry => typeof entry.attrs?.isDirectory === 'function' ? entry.attrs.isDirectory() : (entry.attrs?.mode & 0o170000) === 0o040000;

// Reads the TV's installed version; copies its files only when it is newer than `local`.
export async function pullTVHome({sftp, dir, local, appDir = TV_HOLY_DIR, limits = HOME_LIMITS}) {
  let info;
  try { info = JSON.parse(String(await call(sftp, 'readFile', appDir + '/appinfo.json'))); }
  catch { return {tv: '', adopted: false, reason: 'unreadable'}; }
  const tv = info?.id === 'com.lgapp.holy' && VERSION.test(String(info.version || '')) ? String(info.version) : '';
  if (!tv || !isNewer(tv, local)) return {tv, adopted: false};
  const target = join(dir, tv);
  if (existsSync(join(target, 'index.html'))) return {tv, adopted: true, root: target, cached: true};
  const files = [];
  let bytes = 0;
  async function walk(remote, relative, depth) {
    if (depth > limits.depth) throw Error('La copia de Holy en la TV tiene demasiadas carpetas.');
    for (const entry of await call(sftp, 'readdir', remote)) {
      if (!NAME.test(entry.filename) || entry.filename === '.' || entry.filename === '..') continue;
      const path = [...relative, entry.filename];
      if (directory(entry)) { await walk(remote + '/' + entry.filename, path, depth + 1); continue; }
      if (files.length >= limits.files || (bytes += Number(entry.attrs?.size) || 0) > limits.bytes) throw Error('La copia de Holy en la TV excede el tamaño esperado.');
      files.push(path);
    }
  }
  await walk(appDir, [], 0);
  if (!files.some(path => path.length === 1 && path[0] === 'index.html')) return {tv, adopted: false, reason: 'no-index'};
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    for (const path of files) {
      const body = await call(sftp, 'readFile', appDir + '/' + path.join('/'));
      mkdirSync(join(temporary, ...path.slice(0, -1)), {recursive: true});
      writeFileSync(join(temporary, ...path), body);
    }
    renameSync(temporary, target);
  } catch (error) { rmSync(temporary, {recursive: true, force: true}); throw error; }
  // Keep the two newest copies only.
  for (const old of readdirSync(dir).filter(name => VERSION.test(name)).sort(compareVersions).slice(0, -2)) rmSync(join(dir, old), {recursive: true, force: true});
  return {tv, adopted: true, root: target};
}

export function describeHome(home) {
  if (!home?.adopted) return '';
  return `La TV tiene Holy ${home.tv}, más nuevo que esta computadora (${home.local}): se muestra la versión de la TV para no volver a la anterior. Lo que solo existe en ${home.tv} (como «Mi cola») no se guarda aquí hasta traer esos cambios a esta computadora (git pull).`;
}
