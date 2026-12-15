import {connectTV, findLumaTarget} from './cdp.mjs';
import {BrowserBridge} from './browser-bridge.mjs';
import {openInspectorTunnel} from './inspector-tunnel.mjs';

const bounded = async (operation, ms) => {
  let timer;
  try { return await Promise.race([operation, new Promise(resolve => { timer = setTimeout(resolve, ms); })]); }
  finally { clearTimeout(timer); }
};
// The TV's inspector only listens while a developer app is open: with Holy and Luma closed (another
// app or input in front) the forwarded socket is reset. That is a wait, not a lost connection.
const INSPECTOR_CLOSED = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED']);
export const inspectorClosed = error => error?.name === 'TypeError' && /fetch failed/i.test(error.message) && INSPECTOR_CLOSED.has(error.cause?.code);
// A short, stable reason for the logs: the user-facing message alone («fetch failed») hides it.
export const failureCode = error => String(error?.cause?.code || error?.code || error?.name || '').slice(0, 40);
// The developer shell may launch only its own apps (what ares-launch does).
export const LAUNCH_HOLY = `luna-send-pub -n 1 luna://com.webos.applicationManager/launch '{"id":"com.lgapp.holy"}'`;
// A TV being switched off leaves the network 7–16 s after Holy closes (logs 21/11–05/12): wait
// longer than that before reopening, and only through the reservation that is still alive.
export const REOPEN = { delay: 20000, window: 90000, limit: 2, span: 15 * 60000, resume: 180000 };
const stopBridge = bridge => bridge ? bounded(Promise.resolve().then(() => bridge.stop()).catch(() => {}), 1500) : Promise.resolve();

export class LabRuntime {
  constructor({openTunnel = openInspectorTunnel, connect = connectTV,
    makeBridge = (cdp, options) => new BrowserBridge(cdp, options),
    targets = async endpoint => {
      const response = await fetch(`${endpoint}/json`, {signal: AbortSignal.timeout(3000)});
      if (!response.ok) throw Error('No se pudo consultar el inspector de la TV.');
      return response.json();
    }, selectTarget = findLumaTarget, log = console.log, handoffPause = 120000, now = Date.now, reopen = REOPEN} = {}) {
    Object.assign(this, {openTunnel, connect, makeBridge, targets, selectTarget, log, handoffPause, now, reopen});
    this.reopens = [];
    this.stopping = false; this.state = null; this.generation = 0; this.pausedUntil = 0;
  }
  // «Usar esta computadora» here: forget a pause after yielding the TV and try at once.
  wake() { this.pausedUntil = 0; }
  setState(state, message) {
    if (state === this.state) return;
    this.state = state; this.log(message);
  }
  // Holy closed by the TV mid-video (see recoverableClose): open it again once, when the TV is
  // still on and still ours after REOPEN.delay; at most REOPEN.limit times in REOPEN.span.
  async reopenAfterClose(tunnel) {
    const incident = this.lastPlaybackIncident;
    if (!incident?.resume || incident.reopenTried || typeof tunnel?.run !== 'function') return false;
    const age = this.now() - incident.at;
    if (age < this.reopen.delay) return false;
    incident.reopenTried = true;
    if (age > this.reopen.window) return false;
    this.reopens = this.reopens.filter(at => this.now() - at < this.reopen.span);
    if (this.reopens.length >= this.reopen.limit) {
      this.log(`La TV volvió a cerrar Holy (${incident.title}); no se reabre otra vez para no insistir.`);
      return false;
    }
    try {
      const answer = String(await tunnel.run(LAUNCH_HOLY, 8000) || '');
      if (!/"returnValue"\s*:\s*true/.test(answer)) throw Error(answer.slice(0, 120) || 'sin respuesta');
    }
    catch (error) { this.log(`No se pudo reabrir Holy: ${String(error?.message || error).slice(0, 120)}`); return false; }
    this.reopens.push(this.now());
    incident.resume.relaunched = true;
    this.log(`La TV cerró Holy durante «${incident.title}»; se reabre para seguir donde iba.`);
    return true;
  }
  // The interrupted title for the Holy connection being made, whether this computer reopened
  // Holy or the owner did within REOPEN.resume.
  takeResume(target) {
    const incident = this.lastPlaybackIncident;
    if (!incident?.resume || incident.resumed) return undefined;
    if (!(target?.description === 'com.lgapp.holy' || target?.url?.includes('/com.lgapp.holy/'))) return undefined;
    if (this.now() - incident.at > this.reopen.resume) return undefined;
    incident.resumed = true;
    return incident.resume;
  }
  async detach() {
    const bridge = this.bridge, cdp = this.cdp;
    if (bridge?.lastPlaybackIncident) this.lastPlaybackIncident = bridge.lastPlaybackIncident;
    if (bridge?.tabs) {
      this.sessionTabs = bridge.tabs;
      this.sessionTargetId = cdp?.target.id;
    }
    this.bridge = null; this.cdp = null;
    try { await stopBridge(bridge); } finally { cdp?.close(); }
  }
  disconnect() {
    // Invalidate before awaiting cleanup: a late /json, handshake or start must
    // never attach through a tunnel that has already lost its reservation.
    this.generation++;
    const tunnel = this.tunnel; this.tunnel = null;
    const previous = this.disconnecting;
    const cleanup = this.detach().finally(() => tunnel?.close());
    const operation = Promise.all([previous, cleanup]).then(() => {});
    this.disconnecting = operation;
    return operation.finally(() => { if (this.disconnecting === operation) this.disconnecting = null; });
  }
  step() {
    if (this.stopping) return Promise.resolve();
    // Timers and manual requests can overlap; only one attachment is allowed.
    if (this.stepping) return this.stepping;
    const operation = this.advance();
    this.stepping = operation;
    return operation.finally(() => { if (this.stepping === operation) this.stepping = null; });
  }
  async advance() {
    if (this.disconnecting) await this.disconnecting;
    if (this.stopping) return;
    const generation = this.generation;
    const current = () => !this.stopping && generation === this.generation;
    try {
      // After yielding the TV to another computer, give it time to take it.
      if (!this.tunnel && this.now() < this.pausedUntil) return;
      if (!this.tunnel) {
        const tunnel = await this.openTunnel();
        if (!current()) { await tunnel.close(); return; }
        this.tunnel = tunnel;
        tunnel.closed?.then(reason => {
          if (this.tunnel !== tunnel) return;
          // A TV switched off (or taken by another computer) is never reopened from here.
          if (this.lastPlaybackIncident) this.lastPlaybackIncident.reopenTried = true;
          if (reason?.type === 'handoff') {
            this.pausedUntil = this.now() + this.handoffPause;
            this.lastCause = 'handoff'; this.lastError = `${reason.by || 'Otra computadora'} pidió la TV: se la cedió esta computadora, que espera ${Math.round(this.handoffPause / 60000)} min antes de volver a intentarlo.`;
            this.setState('standby', this.lastError);
          } else {
            this.lastCause = reason?.type || 'lost'; this.lastError = 'Se perdió la conexión con la TV; se reintentará automáticamente.';
            this.setState('offline', this.lastError);
          }
          this.disconnect().catch(() => {});
        });
      }
      if (!current()) return;
      const tunnel = this.tunnel;
      tunnel.assertActive?.();
      let targets;
      try { targets = await this.targets(tunnel.endpoint); }
      catch (error) {
        if (!current() || !inspectorClosed(error)) throw error;
        // Keep the SSH session and its reservation: rebuilding them every few seconds only
        // churned the TV and let another computer slip in between attempts.
        tunnel.assertActive?.();
        await this.detach();
        if (!current()) return;
        this.lastError = null; this.lastCause = 'inspector-closed';
        this.setState('waiting', 'En espera: la TV responde, pero Holy o Luma no está abierto. No se abrirá automáticamente.');
        if (current()) await this.reopenAfterClose(tunnel);
        return;
      }
      const target = this.selectTarget(targets);
      if (!current()) return;
      tunnel.assertActive?.();
      if (!target) {
        await this.detach();
        if (!current()) return;
        this.sessionTabs = null; this.sessionTargetId = null;
        this.lastError = null; this.lastCause = 'app-not-open';
        this.setState('waiting', 'En espera: abre Holy o Luma con el control de la TV. No se abrirá automáticamente.');
        if (current()) await this.reopenAfterClose(tunnel);
        return;
      }
      if (this.connectionClosed || this.cdp?.target.id !== target.id) {
        await this.detach();
        if (!current()) return;
        const connection = await this.connect(tunnel.endpoint, target.description || (target.url?.includes('/com.lgapp.holy/') ? 'com.lgapp.holy' : 'com.lgapp.lab'), {guard:tunnel.assertActive});
        if (!current()) { connection.close(); return; }
        this.cdp = connection;
        if (connection.target.id !== target.id) { await this.detach(); return; }
        this.connectionClosed = false;
        connection.closed?.then(() => { if (this.cdp === connection) this.connectionClosed = true; });
        // tvRun: short read-only shell reads on the TV (memory during playback), through this reserved session.
        const bridge = await this.makeBridge(connection, {target, tabs:this.sessionTargetId === target.id ? this.sessionTabs : undefined, resume:this.takeResume(target), tvRun:typeof tunnel.run === 'function' ? tunnel.run : undefined});
        if (!current()) { await stopBridge(bridge); connection.close(); return; }
        this.bridge = bridge;
        await bridge.start();
        if (!current()) { await stopBridge(bridge); connection.close(); return; }
        tunnel.assertActive?.();
        if (this.connectionClosed) throw Error('La conexión con la TV se cerró durante el inicio.');
        this.lastError = null; this.holder = ''; this.lastCause = '';
        this.setState('connected', `Conexión pasiva: ${target.description || 'Luma'} · ${tunnel.endpoint}`);
      } else {
        await this.bridge.refreshFilters?.();
        if (!current()) return;
        await this.bridge.status();
      }
    } catch (error) {
      if (!current()) return;
      this.lastError = String(error?.message || error).slice(0, 240);
      this.lastCause = error?.code === 'TV_BUSY' ? 'tv-' + (error.reason || 'busy') : failureCode(error);
      this.holder = error?.holder || '';
      await this.disconnect();
      if (!this.stopping) this.setState(error.code === 'TV_BUSY' ? 'standby' : 'offline', this.lastError);
    }
  }
  async close() { this.stopping = true; await this.disconnect(); }
}
