import net from 'node:net';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {readFileSync, writeFileSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {config, saveConfig, tvAddress, lanAddress, webosRegistry} from './desktop-config.mjs';
import {syncDeviceProfile} from '../../scripts/webos-cli.mjs';
const require = createRequire(import.meta.url);

// The router hands the TV a new IP now and then (.134 → .154 → .155, 18–19/11) and the
// service kept knocking on the old one. When the saved address stops answering, look on
// this computer's /24 for something with the webOS developer port open, and accept it only
// if it lets this computer in with its own webOS key: that key works on the user's TV alone,
// so a printer or a neighbour's LG with Developer Mode is never mistaken for it.

export function tcpOpen(host, port, timeout = 1200) {
  return new Promise(resolve => {
    const socket = net.connect({host, port});
    const done = value => { socket.destroy(); resolve(value); };
    socket.setTimeout(timeout, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

// Every other address of this computer's /24 (home networks), never itself.
export function subnetHosts(lan) {
  if (net.isIP(lan) !== 4 || !/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(lan)) return [];
  const prefix = lan.split('.').slice(0, 3).join('.');
  return Array.from({length: 254}, (_, i) => `${prefix}.${i + 1}`).filter(ip => ip !== lan);
}

export async function scanPort(hosts, port, {open = tcpOpen, timeout = 1500, batch = 64} = {}) {
  const found = [];
  for (let i = 0; i < hosts.length; i += batch) {
    const slice = hosts.slice(i, i + batch);
    const results = await Promise.all(slice.map(host => open(host, port, timeout)));
    slice.forEach((host, index) => { if (results[index]) found.push(host); });
  }
  return found;
}

// SSH login with the webOS profile's key (the same one the SDK uses); true only if it is accepted.
export function sshKeyAccepted(host, profile, {home = process.env.USERPROFILE || process.env.HOME || homedir(), timeout = 8000} = {}) {
  return new Promise(resolve => {
    let privateKey;
    try { privateKey = readFileSync(join(home, '.ssh', profile.privateKey?.openSsh || '')); } catch { resolve(false); return; }
    let Client;
    try { Client = createRequire(require.resolve('@webos-tools/cli/package.json'))('ssh2').Client; } catch { resolve(false); return; }
    const ssh = new Client();
    let settled = false;
    const done = value => { if (settled) return; settled = true; clearTimeout(timer); try { ssh.end(); } catch { /* already closed */ } resolve(value); };
    const timer = setTimeout(() => done(false), timeout + 1000);
    ssh.once('ready', () => done(true));
    ssh.once('error', () => done(false));
    ssh.once('close', () => done(false));
    try {
      ssh.connect({host, port: Number(profile.port) || 9922, username: profile.username || 'prisoner', privateKey,
        passphrase: profile.passphrase || undefined, readyTimeout: timeout,
        algorithms: {kex: ['ecdh-sha2-nistp256', 'ecdh-sha2-nistp384', 'ecdh-sha2-nistp521', 'diffie-hellman-group-exchange-sha256', 'diffie-hellman-group14-sha1', 'diffie-hellman-group1-sha1']}});
    } catch { done(false); }
  });
}

// The TV's MAC (its network card's own address) stays the same when its IP changes, and this
// computer's neighbour table (`arp`) says which IP each MAC answers at right now. Windows prints
// «c4-e5-32-8b-52-a8», macOS «c4:e5:32:8b:52:a8» and drops leading zeros («c4:e5:3:…»).
export function normalizeMac(value) {
  const parts = String(value || '').toLowerCase().split(/[:-]/);
  if (parts.length !== 6 || !parts.every(part => /^[0-9a-f]{1,2}$/.test(part))) return '';
  const mac = parts.map(part => part.padStart(2, '0')).join(':');
  // Unresolved («00-00-…»), broadcast and multicast (first octet odd) entries are not a device.
  return mac === '00:00:00:00:00:00' || parseInt(mac.slice(0, 2), 16) & 1 ? '' : mac;
}
export function parseNeighbors(text) {
  const found = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const ip = line.match(/(?:^|[\s(])(\d{1,3}(?:\.\d{1,3}){3})(?=[\s)])/)?.[1];
    const mac = normalizeMac(line.match(/\b([0-9a-f]{1,2}(?:[:-][0-9a-f]{1,2}){5})\b/i)?.[1]);
    if (ip && mac && net.isIP(ip) === 4) found.push({ip, mac});
  }
  return found;
}
export function readNeighbors({run = execFile, platform = process.platform} = {}) {
  return new Promise(resolve => {
    try {
      run('arp', platform === 'win32' ? ['-a'] : ['-an'], {timeout: 4000, windowsHide: true},
        (error, stdout) => resolve(error ? [] : parseNeighbors(stdout)));
    } catch { resolve([]); }
  });
}
// What the user can do so it stops moving at all: a reservation in the router, which needs the MAC.
export const reserveTip = (host, mac) => mac && host
  ? ` Para que no vuelva a cambiar, reserva ${host} para la MAC ${mac} en el router (DHCP).` : '';

export async function findMovedTv({current, exclude = [], lan, port = 9922, open = tcpOpen, verify}) {
  const skip = new Set([current, ...exclude]);
  const candidates = await scanPort(subnetHosts(lan).filter(ip => !skip.has(ip)), port, {open});
  for (const host of candidates) if (await verify(host)) return {host, candidates: candidates.length};
  return {host: '', candidates: candidates.length};
}

// Runs from the service loop. It looks only while the TV is offline, the saved address does
// not answer at all (a TV that answers but refuses is a different problem), and at most every
// `interval` (doubling up to `maxInterval` while nothing is found, e.g. the TV is off).
//
// Ways to the new IP, fastest first; every one is accepted only with the webOS key:
//  1. the two saved copies disagree → whichever of them is the TV;
//  2. the MAC learnt while connected → the IP the neighbour table gives it now (one probe);
//  3. Holy on the TV asked this computer something from another IP (`hint`);
//  4. the whole /24, looking for the developer port.
export function createTvFinder({address, lan, profile, save, log = () => {}, now = Date.now, open = tcpOpen,
  verify = host => sshKeyAccepted(host, profile()), interval = 60000, maxInterval = 600000, find = findMovedTv,
  macs = () => [], remember = () => {}, neighbors = readNeighbors} = {}) {
  let next = 0, wait = interval, running = null, learnt = '';
  const hinted = new Map();
  const moved = (tv, host, via) => {
    save(host); wait = interval; next = 0;
    log('tv-moved', {state: 'found', from: tv.host, to: host, via});
    return {found: host, from: tv.host, via, tip: reserveTip(host, macs()[0])};
  };
  async function byMac(tv, known) {
    const mine = new Set(macs());
    if (!mine.size) return '';
    for (const {ip, mac} of await neighbors()) if (mine.has(mac) && !known.includes(ip) && await open(ip, tv.port) && await verify(ip)) return ip;
    return '';
  }
  async function run() {
    const tv = address(), saved = profile();
    if (!tv.host || !tv.configured || !saved) return {skipped: 'not-configured'};
    const known = [...new Set([tv.host, saved.host].filter(Boolean))];
    if (tv.needsUpdate) {
      // The saved IP and the webOS profile disagree (a save cut in half, 28/11): keep whichever
      // one is the TV, written to both, before looking anywhere else.
      for (const host of known) if (await open(host, tv.port) && await verify(host)) {
        save(host); wait = interval;
        log('tv-address-reconciled', {state: 'found'});
        return {found: host, from: known.find(other => other !== host) || host, reconciled: true};
      }
    } else if (await open(tv.host, tv.port)) { wait = interval; return {skipped: 'answers'}; }
    const mac = await byMac(tv, known);
    if (mac) return moved(tv, mac, 'mac');
    const result = await find({current: tv.host, exclude: known, lan: lan(), port: tv.port, open, verify});
    if (!result.host) {
      next = now() + wait; wait = Math.min(wait * 2, maxInterval);
      log('tv-search', {state: 'not-found', candidates: result.candidates});
      return {found: ''};
    }
    return moved(tv, result.host, 'scan');
  }
  const start = job => {
    running = job().catch(error => { log('tv-search', {state: 'error', error}); return {found: ''}; }).finally(() => { running = null; });
    return running;
  };
  return {
    maybe(state) {
      if (!['offline', 'setup'].includes(state) || running || now() < next) return null;
      next = now() + interval;
      return start(run);
    },
    // Doctor: look right now, whatever the wait (still one search at a time).
    search() { return running || start(run); },
    // The computer slept or changed network: the TV may have moved meanwhile, so the next look
    // is not left 10 minutes away by the back-off of a night with the TV off.
    reset() { next = 0; wait = interval; },
    // Holy on the TV called this computer from `ip`, which is not the saved one. Checked with the
    // key like any other candidate, at most once a minute per address.
    hint(ip) {
      const tv = address();
      if (!ip || net.isIP(ip) !== 4 || running || !tv.configured || ip === tv.host || (hinted.get(ip) || 0) > now()) return null;
      if (hinted.size > 64) hinted.clear();
      hinted.set(ip, now() + interval);
      return start(async () => await open(ip, tv.port) && await verify(ip) ? moved(tv, ip, 'request') : {found: ''});
    },
    // While connected: note the TV's MAC (once per IP), so the next move is found in one probe.
    async learn() {
      const tv = address();
      if (!tv.host || learnt === tv.host) return '';
      learnt = tv.host;
      const mac = (await neighbors()).find(entry => entry.ip === tv.host)?.mac || '';
      if (mac && !macs().includes(mac)) { remember(mac); log('tv-mac', {state: 'learnt'}); }
      return mac;
    },
    get busy() { return !!running; },
  };
}

// This computer's real wiring: saved config, webOS profile and its key.
export const tvProfile = () => webosRegistry().devices?.find(entry => entry.name === config().device);
// The webOS profile's host, written straight into the SDK's registry (atomic, other devices kept).
// `ares-setup-device` did the same in a child process and timed out after 10 s on 28/11, right
// after the computer woke up, leaving the config ahead of the profile. The CLI is only used to
// add a profile that does not exist yet.
export function writeProfileHost(tvIp, {registry = webosRegistry, device = () => config().device, add = syncDeviceProfile} = {}) {
  const {file, devices} = registry();
  const index = Array.isArray(devices) ? devices.findIndex(entry => entry?.name === device()) : -1;
  if (index < 0) { add({device: device(), tvIp}); return; }
  if (devices[index].host === tvIp) return;
  const next = devices.map((entry, at) => at === index ? {...entry, host: tvIp} : entry);
  writeFileSync(file + '.holy-tmp', JSON.stringify(next, null, 4));
  renameSync(file + '.holy-tmp', file);
}
// Profile first, then the config: a failure never leaves the config pointing somewhere the profile is not.
export function saveTvAddress(tvIp) { writeProfileHost(tvIp); saveConfig({...config(), tvIp}); }
// Newest first, at most 4 (wired and Wi-Fi cards each have their own).
export function rememberTvMac(mac) { const saved = config(); saveConfig({...saved, tvMacs: [mac, ...saved.tvMacs.filter(item => item !== mac)].slice(0, 4)}); }
export const localTvFinder = (options = {}) => createTvFinder({address: tvAddress, lan: lanAddress, profile: tvProfile, save: saveTvAddress,
  macs: () => config().tvMacs, remember: rememberTvMac, ...options});
