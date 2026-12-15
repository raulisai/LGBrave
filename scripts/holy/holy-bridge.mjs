import { PlaybackLog } from './playback-log.mjs';
import { playerSafetySource } from './player-safety.mjs';
import { dirname, join } from 'node:path';
import { BrowserBridge } from '../browser-bridge.mjs';
import { origin, packagedPrefix, HOME_PATH } from './config.mjs';
import { entryKey } from './library.mjs';
import { PREFERRED } from './catalog.mjs';
import { KIND_LABEL, targetMatchesLanguage } from './versions.mjs';
import { curtainSource, remoteSource, autoplaySource, theaterSource, seekSource, resumeSource, heartbeatSource, endCardSource, cardFlagSource } from './page-scripts.mjs';
import {homeBootSource} from './home-boot.mjs';
import {playbackDescriptor,validDescriptor,readDescriptorSource,writeDescriptorSource,clearDescriptorSource} from './handoff.mjs';

// Luma's engine (filters, guards, navigation) plus Holy's playback: a title is
// opened at the player its site would show, started automatically behind a
// curtain, and its position is remembered for «Continuar viendo».
const START_TIMEOUT = 45000;
// A server that shows nothing playable this long is swapped for the title's next one.
const SERVER_TIMEOUT = 28000;
const SAVE_EVERY = 10000;
// An episode paused this long shows the pause panel.
const PAUSE_DELAY = 1200;
// Seconds before the end when the next episode's player is looked up (resolve keeps it 150 s).
export const NEXT_PREPARE = 120;
const episodic = item => !!item && item.kind !== 'movie' && !!item.show;
// A server that does not even show a video player is given up sooner than one that is loading.
const EMPTY_TIMEOUT = 15000;
// A player whose video never received a byte (readyState 0 in every frame) has a dead stream: its CDN
// mirror is down (Cuevana's Latino of Game of Thrones 1x4 on the TV, 2026-11-18). Every server that
// worked on the TV had data within 17 s, so this is given up long before the 45 s for slow servers.
const STARVED_TIMEOUT = 25000;
// After this many failed servers of one site, the same title on another site comes first.
const SITE_TRIES = 2;
// A video that stops advancing this long in the middle (not paused by the owner) is moved to
// another server or site, at the same second; at most MAX_RESCUES times per title.
const MID_STALL = 25000;
const MAX_RESCUES = 3;
// The end card appears this close to the end; the next episode starts after NEXT_DELAY.
const END_MARGIN = 4;
// A stream whose last piece never loads stops just short of the end: stuck this long within
// its last 30 s (and not paused by the owner) counts as finished.
const END_STALL = 6000;
const NEXT_DELAY = 6000;

const hostOf = value => { try { return new URL(value).hostname; } catch { return ''; } };
// The TV closes Holy in the middle of a healthy video (target_closed after a clean about:blank:
// jkanime and ok.ru, 24/11–08/12, video ready with 30–60 s buffered). Only such a close may be
// undone: the video was on screen and advancing a moment before, not paused, not hidden behind
// another app, not at its end and not left by the owner.
export const SEEN_FRESH = 8000;
// pixeldrain's file address: the MP4 itself, opened as Chrome's bare video document.
export const directVideoFile = url => /^https:\/\/pixeldrain\.(?:net|com)\/api\/file\/[A-Za-z0-9]{6,16}(?:[?#]|$)/.test(String(url || ''));
// The page may report itself hidden in the last moment before the TV closes it (the system
// hides the app as part of closing it): a video on screen and advancing this recently still counts.
// Owner's Home keeps it hidden much longer before the TV ever closes it.
export const HIDDEN_GRACE = 3000;
// Why a close is not taken as accidental ('' when it is), written with player-disconnected.
// Logs 31/10–15/12: the TV also closes Holy while a chosen title is still opening (City Hunter
// 13/12 and 14/12) and while Holy moves a stuck video to another server (13/12, last frame 30 s
// old). Those are continued too; a paused video, a page hidden for a while, the credits or the
// owner's own exit are not.
export function closeVerdict(session, reason, { now = Date.now(), exiting = false } = {}) {
  const seen = session?.seen, shown = session?.shown;
  if (reason !== 'target_closed') return 'reason';
  if (exiting) return 'exiting';
  if (!/^https:\/\//.test(String(session?.item?.url || '')) || session?.item?.isShow) return 'item';
  const hidden = seen?.hidden && (!shown || now - shown.at > HIDDEN_GRACE);
  if (['resolving', 'opening'].includes(session?.phase)) return hidden ? 'hidden' : '';
  if (session?.phase !== 'playing') return 'phase';
  if (!seen) return 'unseen';
  if (hidden) return 'hidden';
  if (session.userPaused || !seen.hidden && !seen.playing && now - seen.at <= SEEN_FRESH) return 'paused';
  const last = shown || seen;
  if (last.d > 0 && last.d - last.t < 45) return 'credits';
  return '';
}
export const recoverableClose = (session, reason, options) => !closeVerdict(session, reason, options);
// The TV's memory while a video plays: one short read every 30 s through the reserved SSH
// session (no app, no navigation). The TV denies its own reason for closing an app to the
// developer user, so this is the only evidence of memory pressure before a close.
export const TV_MEMORY_EVERY = 30000;
export const TV_MEMORY_COMMAND = "awk '/^(MemAvailable|SwapFree|CmaFree):/{printf \"%s%d \",$1,$2/1024}' /proc/meminfo; " +
  "w=0; for p in $(pidof WebAppMgr); do r=$(awk '/^Vm(RSS|Swap):/{s+=$2} END{print s+0}' /proc/$p/status 2>/dev/null); w=$((w+${r:-0})); done; echo \"web:$((w/1024))\"";
export function parseTVMemory(text) {
  const value = {};
  for (const [, key, number] of String(text || '').matchAll(/(MemAvailable|SwapFree|CmaFree|web):(\d+)/g)) value[key] = Number(number);
  if (!('MemAvailable' in value)) return null;
  return { availMB: value.MemAvailable, swapFreeMB: value.SwapFree ?? -1, cmaFreeMB: value.CmaFree ?? -1, webMB: value.web ?? -1 };
}
export class HolyBridge extends BrowserBridge {
  constructor(cdp, options = {}) {
    super(cdp, { ...options, toolbar: false, home: origin() + HOME_PATH, packagedHome: packagedPrefix + 'index.html' });
    this.playbackLog = options.playbackLog || new PlaybackLog(join(dirname(options.preferencesFile || '.local/browser-settings.json'), 'logs', 'holy-playback.jsonl'));
    this.playbackLog.runId = this.diagnostics.runId;
    const errors = this.errors;
    const pushError = errors.push.bind(errors);
    errors.push = (...entries) => {
      for (const entry of entries) this.playbackLog.write('runtime-error', this.session, { phase: entry.phase, reason: entry.error });
      const length = pushError(...entries);
      if (length > 100) errors.splice(0, length - 100);
      return errors.length;
    };
    this.catalog = options.catalog;
    this.library = options.library;
    this.apiBase = options.apiBase || origin();
    // This computer's name on the network, for YouTube's referrer (see youtubeReferrer).
    this.hostName = /^[a-z0-9-]{1,63}$/i.test(options.hostName || '') ? options.hostName : '';
    this.homeAliases = new Set();
    this.rememberHomeAlias(cdp.target?.url);
    this.mute = options.mute === true;
    this.serverTimeout = options.serverTimeout || SERVER_TIMEOUT;
    this.emptyTimeout = options.emptyTimeout || EMPTY_TIMEOUT;
    this.starvedTimeout = options.starvedTimeout || STARVED_TIMEOUT;
    this.startTimeout = options.startTimeout || START_TIMEOUT;
    this.stallTimeout = options.stallTimeout || 20000;
    this.nextDelay = options.nextDelay || NEXT_DELAY;
    this.pauseDelay = options.pauseDelay || PAUSE_DELAY;
    this.endStall = options.endStall || END_STALL;
    this.midStall = options.midStall || MID_STALL;
    this.remoteContexts = new Set();
    // Cross-origin player iframes may run as their own targets (sessions).
    this.childSessions = new Map();
    this.session = null;
    // The episode the TV closed by accident (lab-runtime reopenAfterClose): continued on connect.
    this.resume = options.resume || null;
    this.resumeWait = options.resumeWait || 15000;
    this.tvRun = typeof options.tvRun === 'function' ? options.tvRun : null;
    this.tvMemoryEvery = options.tvMemoryEvery || TV_MEMORY_EVERY;
  }
  // Once Holy's home is on screen again, the interrupted title continues where it was saved.
  // Anything the owner does first (another title, Back, a player already open) wins.
  async resumeAfterClose(resume) {
    this.resume = null;
    if (!resume?.item?.url) return false;
    const until = Date.now() + this.resumeWait;
    while (!this.stopped && !this.session && !this.isHome(this.frames.get(this.mainFrame) || '')) {
      if (Date.now() > until) return false;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (this.stopped || this.session) return false;
    await this.play({ ...resume.item, ...(resume.version ? { version: resume.version } : {}), ...(resume.versionKind ? { versionKind: resume.versionKind } : {}) });
    if (this.session) this.recordPlayback('resumed-after-close', this.session, { reason: resume.relaunched ? 'relaunched' : 'reopened' });
    return true;
  }
  // One read at a time, at most every tvMemoryEvery; three failures in a row stop it for the session.
  async sampleTVMemory(session) {
    if (!this.tvRun || this.tvMemoryBusy || (session.tvMemoryFailures || 0) >= 3 || Date.now() - (session.tvMemoryAt || 0) < this.tvMemoryEvery) return;
    this.tvMemoryBusy = true; session.tvMemoryAt = Date.now();
    try {
      const memory = parseTVMemory(await this.tvRun(TV_MEMORY_COMMAND, 5000));
      if (!memory) throw Error('sin datos');
      session.tvMemoryFailures = 0;
      session.tvMemory = { at: Date.now(), ...memory };
      if (!session.tvMemoryLow || memory.availMB < session.tvMemoryLow.availMB) session.tvMemoryLow = session.tvMemory;
    } catch { session.tvMemoryFailures = (session.tvMemoryFailures || 0) + 1; }
    finally { this.tvMemoryBusy = false; }
  }
  tvMemoryDetail(session) {
    const tv = session?.tvMemory;
    if (!tv) return {};
    return { tvAvailMB: tv.availMB, tvSwapFreeMB: tv.swapFreeMB, tvCmaFreeMB: tv.cmaFreeMB, tvWebMB: tv.webMB, tvMemoryAgeS: Math.round((Date.now() - tv.at) / 1000), tvAvailMinMB: session.tvMemoryLow?.availMB ?? tv.availMB };
  }
  recordPlayback(event, session, detail = {}) {
    if (session?.opened) detail = { elapsedMs: Date.now() - session.opened, ...detail };
    if (session?.failReason && /failed|timeout/.test(event) && !detail.reason) detail = { ...detail, reason: session.failReason };
    this.playbackLog?.write(event, session, detail);
    this.diagnostics?.event('playback', event, { ...detail, host: hostOf(session?.target), source: session?.item?.source, title: session?.item?.title, position: session?.position?.t, recent: session?.samples || [] }, /error|failed|stalled|exhausted|missing|timeout|disconnected/.test(event) ? 'error' : 'info');
  }
  async start() {
    await super.start();
    this.homeBootScript = (await this.cdp.call('Page.addScriptToEvaluateOnNewDocument', {source:homeBootSource([this.home,this.packagedHome,...[...this.homeAliases].map(alias=>new URL(HOME_PATH,alias).href)]),worldName:this.toolbarWorld})).identifier;
    this.safetyScript = (await this.cdp.call('Page.addScriptToEvaluateOnNewDocument', { source: playerSafetySource([this.home, this.packagedHome]) })).identifier;
    this.remoteScript = (await this.cdp.call('Page.addScriptToEvaluateOnNewDocument', { source: remoteSource([this.home, this.packagedHome], this.home, this.toolbarWorld), worldName: this.toolbarWorld })).identifier;
    // The page already open (e.g. a film when the Mac reconnects) gets the Back handler too.
    await this.armCurrentPage().catch(() => {});
    await this.adoptPlayback().catch(() => {});
    // Older installed homes mark a failed load as complete. A one-shot version
    // change requests fresh data after the old-origin request bridge is ready.
    this.homeRefresh=true;
    await this.status();
    this.homeRefresh=false;
    this.watchTimer = setInterval(() => this.watch().catch(error => this.errors.push({ phase: 'watch', error: error.message })), 1000);
    this.heartbeatTimer = setInterval(() => this.heartbeat(), 2000);
    this.heartbeatTimer.unref?.();
    this.heartbeat();
    this.watchTimer.unref?.();
    this.resumeAfterClose(this.resume).catch(error => this.errors.push({ phase: 'reopen', error: error.message }));
    return this;
  }
  async setupContext(id, context) {
    if (this.isHome(this.frames.get(context.auxData?.frameId))) {
      await this.cdp.call('Runtime.addBinding', {name:'__lgLabCommand',executionContextId:id});
      this.uiContexts.add(id);
      this.status().catch(()=>{});
      return;
    }
    // Also arm documents that were already playing when this computer took over.
    await this.cdp.evaluate(playerSafetySource([this.home, this.packagedHome]), id).catch(() => {});
    return super.setupContext(id, context);
  }
  async armCurrentPage() {
    const { frameTree } = await this.cdp.call('Page.getFrameTree');
    // The target belongs to the Holy app. Remember only its own top-level home,
    // so an already installed home can still use its old computer's API URLs.
    this.rememberHomeAlias(frameTree.frame.url);
    const frames = [];
    const walk = node => { frames.push(node.frame); for (const child of node.childFrames || []) walk(child); };
    walk(frameTree);
    for (const frame of frames.slice(0, 20)) {
      if (!/^https?:/.test(frame.url) || this.isHome(frame.url)) continue;
      const world = await this.cdp.call('Page.createIsolatedWorld', { frameId: frame.id, worldName: this.toolbarWorld }).catch(() => null);
      if (!world?.executionContextId) continue;
      this.remoteContexts.add(world.executionContextId);
      await this.cdp.evaluate(remoteSource([this.home, this.packagedHome], this.home, this.toolbarWorld) + ';' + heartbeatSource(this.toolbarWorld), world.executionContextId).catch(() => {});
    }
  }
  // Tells each page's Back handler that this connection is alive.
  heartbeat() {
    for (const id of this.remoteContexts) this.cdp.evaluate(heartbeatSource(this.toolbarWorld), id).catch(() => this.remoteContexts.delete(id));
    this.publishPlayback().catch(() => {});
  }
  async publishPlayback() {
    if(!this.session||this.stopped||!['playing','opening','manual'].includes(this.session.phase))return;
    const descriptor=playbackDescriptor(this.session,this.toolbarWorld);
    if(descriptor)await this.cdp.evaluate(writeDescriptorSource(descriptor)).catch(()=>{});
  }
  async adoptPlayback() {
    const current=this.frames.get(this.mainFrame)||'';
    if(this.session||this.isHome(current)||!/^https?:/.test(current))return false;
    const descriptor=validDescriptor(await this.cdp.evaluate(readDescriptorSource));
    if(!descriptor||this.session||this.stopped)return false;
    const {item,position,paused,choice:liveChoice,versionKind}=descriptor;
    const opening=!position;
    const held=paused===true&&!opening;
    const remembered=this.library.languageOf?.(item);
    // The live TV choice survives recovery onto a different provider; stored IDs
    // belong only to their own provider and must not travel with the handoff.
    const choice=liveChoice || (remembered?{version:remembered.id,kind:remembered.kind}:{});
    if(!this.library.get(entryKey(item)))this.library.start(item);
    const token=this.sessionToken=(this.sessionToken||0)+1;
    this.session={token,item,key:entryKey(item),phase:opening?'opening':'playing',opened:Date.now(),started:Date.now(),playingAt:Date.now(),resumeAt:opening?this.library.resumeAt(item):0,
      lastSave:0,position,choice,versionKind:versionKind||'',userPaused:held,lastPaused:held,queue:[],tried:new Set([item.source]),candidates:[],target:current,adopted:true};
    if(item.kind!=='movie'&&this.catalog.next)this.session.next=this.catalog.next(item).catch(()=>null);
    await this.publishPlayback();
    return true;
  }
  async event(message) {
    const { method, params = {}, sessionId } = message;
    // A history/BFCache restore may commit without a Fetch Document request.
    if (!sessionId && method === 'Page.frameNavigated' && !params.frame.parentId && !this.isHome(params.frame.url)) this.ownDocumentRequest = null;
    if (method === 'Network.requestWillBeSent' && params.requestId && params.documentURL) {
      // Subresources can be paused before frameNavigated is processed. Preserve
      // the browser's document identity per request instead of trusting the old
      // player URL still present in the frame map.
      this.homeResourceDocuments ||= new Map();
      this.homeResourceDocuments.set((sessionId||'')+':'+params.requestId, {frameId:params.frameId,url:params.documentURL});
      if(this.homeResourceDocuments.size>256)this.homeResourceDocuments.delete(this.homeResourceDocuments.keys().next().value);
    }
    if (!sessionId && method === 'Page.javascriptDialogOpening' && params.type === 'beforeunload' && this.exitingPlayer) {
      // The viewer explicitly requested Home. A site's leave-page prompt must
      // not hold that navigation, but normal dialogs remain untouched.
      await this.cdp.call('Page.handleJavaScriptDialog', {accept:true}).catch(() => {});
      return;
    }
    if (this.session && (this.session.networkErrors || 0) < 10) {
      if (method === 'Network.loadingFailed' && params.type === 'Media' && !params.canceled) {
        this.session.networkErrors = (this.session.networkErrors || 0) + 1;
        this.recordPlayback('media-network-error', this.session, { reason: /^net::[A-Z0-9_]+$/.test(params.errorText || '') ? params.errorText : 'media request failed' });
      }
      if (method === 'Network.responseReceived' && params.type === 'Media' && params.response?.status >= 400) {
        this.session.networkErrors = (this.session.networkErrors || 0) + 1;
        this.recordPlayback('media-http-error', this.session, { reason: 'HTTP ' + params.response.status });
      }
    }
    const rootEvent = !sessionId && (!params.targetId || params.targetId === this.cdp.target?.id);
    if (this.session && rootEvent && ['Inspector.targetCrashed', 'Target.targetCrashed', 'Inspector.detached'].includes(method) && !this.session.disconnected) {
      this.session.disconnected = true;
      const reason = ['target_closed', 'replaced_with_devtools', 'render_process_gone', 'canceled_by_user'].includes(params.reason) ? params.reason : method;
      this.lastPlaybackIncident = { at: Date.now(), title: this.session.item?.title || '', reason, position: this.session.position?.t || 0 };
      const verdict = closeVerdict(this.session, reason, { exiting: this.exitingPlayer });
      if (!verdict) {
        const { version, kind } = this.session.choice || {};
        this.lastPlaybackIncident.resume = { item: this.session.item, version: version || '', versionKind: kind || this.session.versionKind || '' };
      }
      const { seen, shown } = this.session, ago = value => value ? Date.now() - value.at : -1;
      this.recordPlayback('player-disconnected', this.session, { reason, resume: verdict || 'yes',
        seenMs: ago(seen), seenPlaying: !!seen?.playing, seenHidden: !!seen?.hidden, shownMs: ago(shown), ...this.tvMemoryDetail(this.session) });
    }
    if (this.session && !sessionId && method === 'Page.frameNavigated' && !params.frame.parentId && params.frame.url === 'about:blank')
      this.recordPlayback('player-blank', this.session, { reason: 'top-frame-about-blank' });
    if (method === 'Runtime.executionContextCreated' && !sessionId && params.context.name === this.toolbarWorld) {
      this.remoteContexts.add(params.context.id);
      this.cdp.evaluate(heartbeatSource(this.toolbarWorld), params.context.id).catch(() => {});
    }
    // Back on a page may also reach the home on its own: close the playback session there.
    if (method === 'Page.frameNavigated' && !sessionId && !params.frame.parentId && this.isHome(params.frame.url)) this.exitingPlayer = false;
    if (method === 'Page.frameNavigated' && !sessionId && !params.frame.parentId && this.session && this.session.phase !== 'resolving' &&
        this.isHome(params.frame.url)) {
      this.endSession(true, {waitForPage:false}).catch(() => {});
    }
    if (method === 'Runtime.executionContextDestroyed') this.remoteContexts.delete(params.executionContextId);
    if (method === 'Runtime.executionContextsCleared' && !sessionId) this.remoteContexts.clear();
    if (method === 'Target.attachedToTarget' && ['iframe', 'page'].includes(params.targetInfo?.type)) this.childSessions.set(params.sessionId, { enabled: false, contexts: new Set() });
    if (method === 'Target.detachedFromTarget') this.childSessions.delete(params.sessionId);
    const child = sessionId && this.childSessions.get(sessionId);
    if (child) {
      if (method === 'Runtime.executionContextCreated' && params.context.auxData?.isDefault) {
        child.contexts.add(params.context.id);
        await this.cdp.call('Runtime.evaluate', { expression: playerSafetySource([this.home, this.packagedHome]), contextId: params.context.id }, sessionId).catch(() => {});
      }
      if (method === 'Runtime.executionContextDestroyed') child.contexts.delete(params.executionContextId);
      if (method === 'Runtime.executionContextsCleared') child.contexts.clear();
    }
    // Child-session context ids are their own numbering: never let them clear the main page's.
    if (sessionId && method.startsWith('Runtime.')) return;
    // Players may return to Home/Search or operate the existing card only.
    if (method === 'Runtime.bindingCalled' && params.name === '__lgLabCommand' && !this.uiContexts.has(params.executionContextId)) {
      if (!this.remoteContexts.has(params.executionContextId)) return;
      let command = null;
      try { command = JSON.parse(params.payload); } catch { return; }
      if (command?.action === 'back') await this.command({ action: 'back' }).catch(error => this.errors.push({ phase: 'back', error: error.message }));
      if (command?.action === 'voice-search') await this.command({action:'voice-search'}).catch(error => this.errors.push({phase:'voice-search',error:error.message}));
      if (command?.action === 'card') await this.cardInput(command).catch(error => this.errors.push({ phase: 'card', error: error.message }));
      return;
    }
    return super.event(message);
  }
  // Holy's own home (served by this Mac) is never filtered: uBlock's LAN rules
  // would otherwise stop a player page from returning to a local address.
  rememberHomeAlias(value) {
    try {
      const url = new URL(value);
      if (['http:', 'https:'].includes(url.protocol) && this.isHome(url.href)) this.homeAliases.add(url.origin);
    } catch { /* A packaged home has no HTTP origin to translate. */ }
  }
  async request(params, sessionId) {
    const sourceKey=(sessionId||'')+':'+params.networkId;
    const documentIdentity=this.homeResourceDocuments?.get(sourceKey);
    this.homeResourceDocuments?.delete(sourceKey);
    if(!sessionId && params.frameId===this.mainFrame && params.resourceType==='Document'){
      this.ownDocumentRequest=this.isHome(params.request.url)?{frameId:params.frameId,url:params.request.url}:null;
    }
    if (!sessionId && params.resourceType === 'Document' && this.isHome(params.request.url) && this.exitingPlayer) {
      // The return has actually started. Keep feedback, cancel the local retry
      // so it cannot abort this healthy request and restart loading the menu.
      for (const id of this.remoteContexts) this.cdp.evaluate('window.__holyBackHandled&&window.__holyBackHandled(true)',id).catch(()=>{});
    }
    try {
      const url = new URL(params.request.url);
      // WAM can omit Origin for the packaged app. Only this owned top frame may
      // identify itself to its own API; external players/iframes never receive it.
      const ownedHome = params.frameId === this.mainFrame && this.isHome(this.frames.get(params.frameId) || '');
      const browserHome=!sessionId && params.frameId===this.mainFrame && documentIdentity?.frameId===params.frameId && this.isHome(documentIdentity.url);
      // Fetch can precede Network identity (or omit networkId) on webOS. The
      // browser-observed top-document request also identifies its public JS/CSS,
      // without making its API or any other LAN route available to a website.
      const ownedDocument=!sessionId && this.ownDocumentRequest?.frameId===params.frameId && this.isHome(this.ownDocumentRequest.url);
      const ownAsset=url.pathname.startsWith(HOME_PATH+'assets/') && ['Script','Stylesheet'].includes(params.resourceType);
      if(ownAsset&&url.origin===new URL(this.apiBase).origin)this.recorder?.write('HOMEASSET',JSON.stringify({main:params.frameId===this.mainFrame,ownedHome,browserHome,ownedDocument,networkId:!!params.networkId,session:!!sessionId}));
      if ((ownedHome || (ownAsset && (browserHome||ownedDocument))) && url.origin === new URL(this.apiBase).origin && url.pathname.startsWith(HOME_PATH)) {
        await this.cdp.call('Fetch.continueRequest',{requestId:params.requestId},sessionId).catch(()=>{});
        return;
      }
      if (ownedHome && url.pathname.startsWith('/holy-api/') &&
          (url.origin === new URL(this.apiBase).origin || this.homeAliases.has(url.origin))) {
        const destination = new URL(url.pathname + url.search, this.apiBase);
        const headers = Object.entries(params.request.headers || {}).filter(([name]) => !['origin', 'host', ':authority'].includes(name.toLowerCase()))
          .map(([name,value]) => ({name,value:String(value)}));
        headers.push({name:'Origin',value:new URL(this.apiBase).origin});
        await this.cdp.call('Fetch.continueRequest', {requestId:params.requestId,url:destination.href,headers},sessionId).catch(() => {});
        return;
      }

      // Do not redirect arbitrary LAN requests or website/player resources.
      // Only the origin observed on Holy's own home may retain an old address.
      if (this.homeAliases.has(url.origin) && url.origin !== new URL(this.apiBase).origin &&
          (url.pathname.startsWith('/holy-api/') || url.pathname.startsWith(HOME_PATH))) {
        const destination = new URL(url.pathname + url.search, this.apiBase);
        await this.cdp.call('Fetch.continueRequest', { requestId: params.requestId, url: destination.href }, sessionId).catch(() => {});
        return;
      }
    } catch { /* Non-HTTP URLs follow the normal request path. */ }
    if (params.resourceType === 'Document' && this.isHome(params.request.url)) {
      await this.cdp.call('Fetch.continueRequest', { requestId: params.requestId }, sessionId).catch(() => {});
      return;
    }
    return super.request(params, sessionId);
  }
  statusPayload() {
    const session = this.session && { phase: this.session.phase, title: this.session.item.title, error: this.session.error || '', site: this.session.site || '' };
    return { ...super.statusPayload(), holy: { apiBase: this.apiBase, catalogVersion: this.homeRefresh?'connection:'+this.toolbarWorld:this.catalog?.version || 0, libraryVersion: this.library?.version || 0, refreshing: !!this.catalog?.refreshing, session } };
  }
  async command(command) {
    const { action, value } = command;
    if (action === 'play') return this.play(value);
    if (action === 'prepare') { this.prepare(value); return; }
    if (action === 'voice-search') {
      const target = new URL(this.home); target.hash = 'search=voice';
      return this.leavePlayer(target.href);
    }
    if (action === 'refresh-catalog') { this.catalog.refresh().then(() => this.status()).catch(() => {}); return this.status(); }
    if (action === 'forget') { this.library.remove(String(value ?? '')); return this.status(); }
    // Back leaves a player in one press. «Ver capítulos» remains an explicit action.
    if (action === 'back' || action === 'forward') {
      const current = this.frames.get(this.mainFrame) || '';
      const onHome = this.isHome(current);
      if (action === 'forward' || (onHome && !this.session)) return;
      if (['versions', 'servers'].includes(this.session?.card?.kind)) {
        const open = this.session; await this.hideEndCard(open); await this.showPauseCard(open);
        if (this.session === open) for (const id of this.remoteContexts) this.cdp.evaluate('window.__holyBackHandled&&window.__holyBackHandled()', id).catch(() => {});
        return;
      }
      command = { action: 'home' };
    }
    if (command.action === 'home') {
      return this.leavePlayer();
    }
    return super.command(command);
  }
  leavePlayer(url = this.home) {
    if (this.returning?.url === url) return this.returning.promise;
    const session = this.session;
    this.recordPlayback('exit-requested', session);
    this.exitingPlayer = true;
    // Cancel and persist immediately. Player JS, status delivery and script
    // removal must never hold navigation behind their 15-second CDP timeouts.
    this.endSession(true, {waitForPage:false}).catch(error => this.errors.push({phase:'exit-save',error:error.message}));
    this.showSettings = false;
    this.explicitNavigationURL = url;
    this.beginNavigation(url);
    this.cdp.call('Page.stopLoading').catch(() => {});
    // Holy's own pages keep their policy (the bypass was only for a bare video file).
    if (this.bypassingCSP) { this.bypassingCSP = false; this.cdp.call('Page.setBypassCSP', { enabled: false }).catch(() => {}); }
    const returning = {url};
    this.returning = returning;
    returning.promise = this.cdp.call('Page.navigate', {url}).then(result => {
      if (result?.errorText) throw Error(result.errorText);
    }).finally(() => { if (this.returning === returning) this.returning = null; });
    this.status().catch(() => {});
    return returning.promise;
  }
  // Home, opening the series' episode list on that episode (the home reads it from the address).
  async toEpisodes(item) {
    const show = { source: item.source, kind: item.kind, title: item.title, show: item.show, url: item.show, isShow: true,
      poster: item.poster || '', backdrop: item.backdrop || '', genres: (item.genres || []).slice(0, 4), episode: item.episode || null, at: item.url };
    const url = this.home + '#episodes=' + encodeURIComponent(JSON.stringify(show));
    return this.leavePlayer(url);
  }
  // The owner rests on a card: find its player now (JKAnime copy first for anime), so OK
  // opens it at once. Runs in the background, one at a time, never for the same title twice
  // in a minute, and never during playback.
  prepare(value) {
    if (!value || typeof value !== 'object' || value.isShow || !/^https:\/\//.test(String(value.url || '')) || !this.catalog?.resolve) return;
    if (this.session || this.preparing) return;
    this.prepared ||= new Map();
    if (Date.now() - (this.prepared.get(value.url) || 0) < 60000) return;
    this.prepared.set(value.url, Date.now());
    if (this.prepared.size > 50) this.prepared.delete(this.prepared.keys().next().value);
    this.preparing = (async () => {
      const preference = this.catalog.preference ? await this.catalog.preference(value).catch(() => null) : null;
      if (preference?.site && value.source !== preference.site && this.catalog.elsewhere) {
        const copies = await this.catalog.elsewhere(value, new Set([value.source, ...(preference.skip || [])]), { only: preference.any ? undefined : preference.site, kind: preference.kind }).catch(() => []);
        if (copies[0] && await this.catalog.resolve(copies[0]).catch(() => null)) return;
      }
      await this.catalog.resolve(value).catch(() => null);
    })().finally(() => { this.preparing = null; });
  }
  // value: a catalogue item, or a «Continuar viendo» entry (same shape).
  async play(value) {
    if (!value || typeof value !== 'object' || !/^https:\/\//.test(String(value.url || ''))) throw Error('Ese título no tiene una dirección válida.');
    // A whole series opens its episode list on the TV; only episodes and films are played.
    if (value.isShow) throw Error('Elige un episodio de la serie.');
    const token = this.sessionToken = (this.sessionToken || 0) + 1;
    this.returning = null;
    this.exitingPlayer = false;
    await this.endSession(false);
    if (this.sessionToken !== token || this.stopped) return;
    const known = this.catalog?.find(value.url);
    const previous = this.library.get(entryKey(value));
    const { version: askedVersion, versionKind: askedKind, ...clean } = value;
    const item = { ...(previous || {}), ...(known || {}), ...clean, genres: known?.genres?.length ? known.genres : value.genres || previous?.genres || [] };
    // The language: the one just picked, else the one remembered for this series.
    const remembered = this.library.languageOf?.(item);
    const choice = askedVersion || askedKind ? { version: askedVersion, kind: askedKind } : remembered ? { version: remembered.id, kind: remembered.kind } : {};
    const session = this.session = { token, item, choice, key: entryKey(item), phase: 'resolving', started: Date.now(), resumeAt: this.library.resumeAt(item), lastSave: 0 };
    // The curtain is registered before navigating so it covers the site's first paint.
    if (!await this.installCurtain(session, curtainSource({ homes:[this.home,this.packagedHome,...this.homeAliases], title: item.title, subtitle: item.subtitle || (item.year ? String(item.year) : ''), backdrop: item.backdrop || item.poster || '', message: session.resumeAt ? 'Volviendo a donde te quedaste…' : 'Preparando el vídeo…' }))) return;
    await this.status();
    if (this.session !== session) return;
    session.tried = new Set([item.source]);
    let target = null;
    // Anime: the same episode on JKAnime first (the owner's choice), also anime a site lists as a series;
    // the picked site stays as the next option.
    const preference = this.catalog.preference ? await this.catalog.preference(item).catch(() => null) : PREFERRED[item.kind] ? { site: PREFERRED[item.kind], kind: item.kind } : null;
    const preferred = preference?.site;
    if (this.session !== session) return;
    if (preferred && item.source !== preferred && this.catalog.elsewhere) {
      session.tried = new Set([preferred]);
      session.candidates = [];
      await this.curtain(`window.__holyCurtain&&__holyCurtain.say(${JSON.stringify('Buscando en ' + (preference.label || this.catalog.connector?.(preferred)?.name || 'JKAnime') + '…')})`);
      if (this.session !== session) return;
      // any: the same title on whichever of the owner's sites has it (the public catalogue's own players fail here).
      const copies = await this.catalog.elsewhere(item, new Set([item.source, ...(preference.skip || [])]), { only: preference.any ? undefined : preferred, kind: preference.kind }).catch(() => []);
      for (const copy of copies.slice(0, preference.any ? 4 : 2)) {
        if (this.session !== session) return;
        if (preference.any) session.tried.add(copy.source);
        target = await this.catalog.resolve(copy, session.choice).catch(() => null);
        if (target && !targetMatchesLanguage(target, copy, session.choice)) target = null;
        if (target) { session.item = { ...copy, title: item.title, poster: item.poster || copy.poster, backdrop: item.backdrop || copy.backdrop, genres: item.genres?.length ? item.genres : copy.genres }; session.site = this.catalog.connector?.(preference.any ? copy.source : preferred)?.name || copy.source; break; }
      }
      if (this.session !== session) return;
      // The picked copy is the next choice if JKAnime fails, then the other sites.
      session.candidates = [item];
    }
    if (!target) {
      if (preferred && item.source !== preferred) { session.candidates = []; session.tried.add(item.source); }
      try { target = await this.catalog.resolve(item, session.choice); } catch (error) { session.resolveError = error; }
    }
    if (this.session !== session) return;
    // A site with no copies elsewhere (One Pace) opens the language it has, with a notice below.
    const only = !!this.catalog.connector?.(item.source)?.noCopies;
    if (target && !only && !targetMatchesLanguage(target, item, session.choice)) { this.recordPlayback('language-skipped', session); target = null; }
    // No player on its own site: the same title on another of the owner's sites.
    if (!target) target = await this.findElsewhere(session);
    if (this.session !== session) return;
    if (!target && !session.resolveError?.unsafe && this.catalog.pageFallback?.(item) && targetMatchesLanguage({}, item, session.choice)) target = { url: this.catalog.liveURL?.(item.url) || item.url };
    if (!target) {
      // Refuse rather than open a page known to close the app.
      session.phase = 'failed';
      this.recordPlayback('attempt-failed', session, { reason: session.resolveError?.message || 'sin reproductor en ningún sitio' });
      session.error = session.choice?.kind ? `No se pudo abrir ${KIND_LABEL[session.choice.kind] || 'el idioma elegido'}. Prueba otro servidor o cambia Idioma.` : session.resolveError?.message || 'No se encontró un reproductor para este título en tus sitios.';
      await this.dropCurtainScript();
      await this.status();
      return;
    }
    await this.openTarget(session, target);
  }
  // YouTube refuses some restricted embeds when the referrer is an IP address (192.168.x.x, 127.0.0.1:
  // «Este video no está disponible») and plays the same video for a host name (2026-11-17, «El chico nuevo»).
  youtubeReferrer() {
    try {
      const url = new URL(this.apiBase);
      if (/^\d{1,3}(\.\d{1,3}){3}$|^\[/.test(url.hostname)) url.hostname = this.hostName || 'localhost';
      return url.origin + '/';
    } catch { return 'http://localhost/'; }
  }
  async openTarget(session, target) {
    if (this.session !== session || this.stopped) return;
    this.library.start(session.item);
    session.key = entryKey(session.item);
    // After a rescue the second comes from the stalled server, whatever site plays next.
    session.resumeAt = session.forceResume || this.library.resumeAt(session.item);
    session.serverChoices = [...new Set([target.url, ...(target.alternatives || [])].filter(url => typeof url === 'string' && /^https:\/\//.test(url)))];
    session.queue = session.serverChoices.filter(url => url !== target.url);
    const youtubeEmbed = session.item.source === 'youtube' && /^https:\/\/www\.youtube-nocookie\.com\/embed\/[\w-]{11}\?/.test(target.embed || '');
    session.referrer = youtubeEmbed ? this.youtubeReferrer() : target.referrer;
    // Languages of this episode (when the site offers several) and the one being played.
    session.versions = Array.isArray(target.versions) ? target.versions : [];
    session.version = target.version || '';
    session.versionKind = ['dub','sub','orig'].includes(target.versionKind) ? target.versionKind : '';
    session.servers = (session.servers || 0) + 1;
    session.siteServers = 1; session.sawVideo = false;
    // The remembered (or asked) language is not in this episode: say which one opens instead.
    const otherKind = !!(session.choice?.kind && session.versionKind && session.versionKind !== session.choice.kind);
    if ((target.matched === false || otherKind) && (session.choice?.version || session.choice?.kind) && !session.languageNoticed) {
      session.languageNoticed = true;
      const now = session.versions.find(version => version.id === session.version);
      const asked = KIND_LABEL[session.choice.kind] || 'ese idioma';
      await this.curtain(`window.__holyCurtain&&__holyCurtain.say(${JSON.stringify(`Sin «${asked}» en este episodio: se abre en ${now?.label || 'otro idioma'}`)})`);
      if (this.session !== session || this.stopped) return;
    }
    await this.openServer(session, youtubeEmbed ? target.embed : target.url);
  }
  // Every server of this language failed: the same episode in its other languages (the same
  // kind first) before another site. The remembered language stays the owner's choice.
  async nextVersion(session) {
    if (this.session !== session || this.stopped) return false;
    const versions = session.versions || [];
    if (versions.length < 2) return false;
    session.versionsTried ||= new Set();
    session.versionsTried.add(session.version);
    const current = versions.find(version => version.id === session.version);
    const next = versions.filter(version => !session.versionsTried.has(version.id) && (!session.choice?.kind || version.kind === session.choice.kind))
      .sort((a, b) => (b.kind === current?.kind) - (a.kind === current?.kind))[0];
    if (!next) return false;
    session.versionsTried.add(next.id);
    if (!this.curtainScript) {
      const item = session.item;
      if (!await this.installCurtain(session, curtainSource({ homes:[this.home,this.packagedHome,...this.homeAliases], title: item.title, subtitle: item.subtitle || '', backdrop: item.backdrop || item.poster || '', message: 'Probando otro idioma…' }))) return false;
    }
    await this.curtain(`window.__holyCurtain&&__holyCurtain.say(${JSON.stringify(`${current?.label || 'Ese idioma'} no se pudo abrir: probando ${next.label}…`)})`);
    if (this.session !== session) return true;
    const target = await this.catalog.resolve(session.item, { version: next.id, kind: next.kind }).catch(() => null);
    if (this.session !== session) return true;
    if (!target || target.version !== next.id) return this.nextVersion(session);
    session.languageNoticed = true;
    await this.openTarget(session, target);
    return true;
  }
  // Next site with the same title that resolves to a player; null when none is left.
  async findElsewhere(session) {
    if (!this.catalog.elsewhere) return null;
    const more = async () => {
      session.searched = true;
      await this.curtain(`window.__holyCurtain&&__holyCurtain.say('Buscando este título en tus otros sitios…')`);
      if (this.session !== session) return;
      session.candidates = [...(session.candidates || []), ...await this.catalog.elsewhere(session.item, session.tried).catch(() => [])];
    };
    if (!session.candidates?.length && !session.searched) await more();
    while (this.session === session) {
      if (!session.candidates.length) { if (session.searched) break; await more(); continue; }
      const candidate = session.candidates.shift();
      if (session.tried.has(candidate.source)) continue;
      session.tried.add(candidate.source);
      const name = this.catalog.connector?.(candidate.source)?.name || candidate.source;
      await this.curtain(`window.__holyCurtain&&__holyCurtain.say(${JSON.stringify('Probando en ' + name + '…')})`);
      if (this.session !== session) return null;
      const target = await this.catalog.resolve(candidate, session.choice).catch(() => null);
      if (this.session !== session) return null;
      if (target && !targetMatchesLanguage(target, candidate, session.choice)) { this.recordPlayback('language-skipped', session); continue; }
      if (target) {
        // A film's length is known by now: the copy must last about the same (checked once it plays).
        if (session.item.kind === 'movie' && (session.position?.d || 0) > 1200) session.expect ||= { d: session.position.d, at: (session.resumeAt || 0) + 5 };
        session.lengthChecked = false;
        // Keep the owner's title and artwork; play the other site's copy.
        session.item = { ...candidate, title: session.item.title || candidate.title, poster: session.item.poster || candidate.poster, backdrop: session.item.backdrop || candidate.backdrop, genres: session.item.genres?.length ? session.item.genres : candidate.genres };
        session.site = name;
        return target;
      }
    }
    return null;
  }
  // Every server of this copy failed: another site, else give up.
  async nextSite(session) {
    if (this.session !== session || this.stopped) return false;
    if (!this.curtainScript) {
      const item = session.item;
      if (!await this.installCurtain(session, curtainSource({ homes:[this.home,this.packagedHome,...this.homeAliases], title: item.title, subtitle: item.subtitle || '', backdrop: item.backdrop || item.poster || '', message: 'Buscando en otro sitio…' }))) return false;
    }
    const target = await this.findElsewhere(session);
    if (!target || this.session !== session) return false;
    await this.openTarget(session, target);
    return true;
  }
  async openServer(session, url) {
    if (this.session !== session || this.stopped) return;
    session.phase = 'opening'; session.opened = Date.now(); session.target = url; session.position = null; session.userPaused = session.lastPaused = false; this.resetStallClocks(session);
    this.recordPlayback('server-opening', session);
    // A bare video file (One Pace on pixeldrain) carries default-src 'self': it has no page code to
    // protect, but that policy hides Holy's images (curtain, next episode). Only for those files.
    const bypass = directVideoFile(url);
    if (bypass || this.bypassingCSP) { this.bypassingCSP = bypass; await this.cdp.call('Page.setBypassCSP', { enabled: bypass }).catch(() => {}); }
    await this.prepareDocument(url);
    if (this.session !== session || this.stopped) return;
    this.explicitNavigationURL = url;
    this.beginNavigation(url);
    await this.status();
    if (this.session !== session || this.stopped) return;
    const result = await this.cdp.call('Page.navigate', { url, ...(session.referrer ? { referrer: session.referrer } : {}) }).catch(error => ({ errorText: error.message }));
    if (result.errorText && this.session === session) {
      session.failReason = result.errorText;
      if (await this.serverFailed(session)) return;
      session.phase = 'failed'; await this.navigationFailed(this.readableError(result.errorText));
    }
  }
  // The title's next server, behind the same curtain.
  async nextServer(session) {
    if (this.session !== session || this.stopped) return;
    // That player failed: the next time this title is opened, ask its site again.
    if (session.item?.url) this.catalog.forgetPlayer?.(session.item.url);
    const url = session.queue.shift();
    session.servers++;
    session.siteServers = (session.siteServers || 0) + 1; session.sawVideo = false;
    // After a start the curtain script was dropped: cover the next server's page again.
    if (!this.curtainScript) {
      const item = session.item;
      if (!await this.installCurtain(session, curtainSource({ homes:[this.home,this.packagedHome,...this.homeAliases], title: item.title, subtitle: item.subtitle || '', backdrop: item.backdrop || item.poster || '', message: 'Probando otro servidor…' }))) return;
    }
    await this.curtain(`window.__holyCurtain&&__holyCurtain.say(${JSON.stringify('Probando otro servidor (' + session.servers + ')…')})`);
    await this.openServer(session, url);
  }
  async evaluateWithGesture(expression, contextId, sessionId) {
    const result = await this.cdp.call('Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true, userGesture: true }, sessionId);
    if (result.exceptionDetails) throw Error(result.exceptionDetails.text || 'evaluate');
    return result.result?.value;
  }
  // Every frame of the page: main-target contexts plus player iframes in their own sessions.
  // Child sessions are only inspected during playback, and enabled lazily.
  async playerContexts() {
    for (const [sessionId, child] of this.childSessions) {
      if (child.enabled) continue;
      child.enabled = true;
      child.safetyScript = (await this.cdp.call('Page.addScriptToEvaluateOnNewDocument', { source: playerSafetySource([this.home, this.packagedHome]) }, sessionId).catch(() => null))?.identifier;
      await this.cdp.call('Runtime.enable', {}, sessionId).catch(() => this.childSessions.delete(sessionId));
      await this.cdp.call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => {});
    }
    return [...this.pageContexts().map(id => ({ id })), ...[...this.childSessions].flatMap(([sessionId, entry]) => [...entry.contexts].map(id => ({ id, sessionId })))];
  }
  isUserPaused(session) { return !!(session?.userPaused || session?.lastPaused || ['pause','versions','servers'].includes(session?.card?.kind)); }
  resetStallClocks(session) { session.stall = null; session.midStall = null; session.endStall = null; session.missingSince = 0; }
  // Every second during a session: start the player, then save the position.
  async watch() {
    const session = this.session;
    if (!session || this.watching || !['opening', 'playing', 'manual'].includes(session.phase)) return;
    this.watching = true;
    try {
    if (this.navigation.phase === 'loading' && session.phase === 'opening' && Date.now() - session.opened < 4000) return;
    const page = this.frames?.get(this.mainFrame) || '';
    if (!/^https?:/.test(page) || this.isHome(page)) {
      if (!this.isUserPaused(session) && session.phase === 'opening' && (this.navigation.phase === 'error' || Date.now()-session.opened>this.serverTimeout)) { session.failReason = this.navigation.error || 'la página del reproductor no abrió'; await this.serverFailed(session); }
      return;
    }
      const passive = session.phase !== 'opening' || this.isUserPaused(session);
      const results = (await Promise.all((await this.playerContexts()).map(({ id, sessionId }) => Promise.race([
        this.evaluateWithGesture(autoplaySource({ passive, mute: this.mute }), id, sessionId).catch(() => null),
        new Promise(resolve => setTimeout(resolve, 2500, null))
      ])))).filter(Boolean);
      if (this.session !== session) return;
      if (results.some(frame => frame.videos.length)) session.sawVideo = true;
      session.frames = results.map(frame => ({ url: frame.url.split('?')[0], top: frame.top, videos: frame.videos.length, action: frame.action })).slice(0, 12);
      const videos = results.flatMap(frame => frame.videos).filter(video => video.d > 60);
      // Keep observing the feature we were watching, even if an advert in another frame plays.
      const knownDuration = session.position?.d || 0;
      const matching = videos.filter(video => knownDuration > 60 && Math.abs(video.d - knownDuration) < 2);
      const candidates = matching.length ? matching : this.isUserPaused(session) && knownDuration > 60 ? [] : videos;
      const primary = [...candidates].sort((a,b) => (b.area || 0) - (a.area || 0) || b.d - a.d)[0];
      const wasPaused = this.isUserPaused(session);
      if (primary) {
        const held = !!(!primary.ended && (primary.userPaused && primary.t > 0 || primary.paused && (session.phase === 'playing' || wasPaused)));
        if (held !== !!session.userPaused) this.recordPlayback(held ? 'pause-hold' : 'pause-released', session, {paused:held});
        session.userPaused = session.lastPaused = held;
        if (held || wasPaused) this.resetStallClocks(session);
        if (held && session.card?.kind === 'end') { await this.hideEndCard(session); if (this.session !== session) return; }
      }
      const playing = primary && !primary.paused && !session.userPaused && primary.t > 0 ? primary : null;
      if (primary) session.seen = { at: Date.now(), playing: !!playing, hidden: results.some(frame => frame.hidden === true), t: primary.t, d: primary.d };
      if (primary && session.seen.playing && !session.seen.hidden) session.shown = session.seen;
      // Inspect the player before reacting to navigation errors or expired opening clocks.
      // A player page that is still empty when it finishes loading (Nupload builds JW Player by
      // script) is not a dead server yet: give it the usual opening time to show its video.
      const building = this.navigation.empty && session.phase === 'opening' && Date.now() - session.opened < (session.sawVideo ? this.serverTimeout : this.emptyTimeout);
      if (this.navigation.phase === 'error' && !this.isUserPaused(session) && !primary && !building) {
        if (session.phase === 'opening') session.failReason = this.navigation.error || 'error de navegación';
        if (session.phase === 'opening' && await this.serverFailed(session)) return;
        if (session.phase === 'playing') { await this.rescue(session, session.position?.t || 0); return; }
        if (this.session === session) { await this.endSession(); await this.status(); }
        return;
      }
      if (playing && session.phase !== 'playing') await this.started(session, primary.d);
      if (this.session !== session) return;
      // A server that starts but never gets past its first seconds (still «playing») is
      // stalled: swap it for the next one. A paused video is the owner's choice and stays.
      if (playing && playing.t < 15 && (session.rescues || 0) < MAX_RESCUES) {
        const stall = session.stall;
        if (!stall || playing.t > stall.t + 0.5) session.stall = { t: playing.t, since: Date.now() };
        else if (Date.now() - stall.since > this.stallTimeout) { session.stall = null; this.recordPlayback('start-stalled', session, playing); await this.rescue(session, playing.t); return; }
      }
      const best = playing || (session.phase === 'playing' ? primary : null);
      // Another site's copy that lasts much more or less than the film being watched is another film
      // (Iron Man of 2 h 06 relayed to an 83-minute animated Iron Man): leave it for the next site.
      if (session.expect && best?.d > 1200 && !session.lengthChecked && session.phase === 'playing') {
        session.lengthChecked = true;
        if (Math.abs(best.d - session.expect.d) / session.expect.d > 0.12 && (session.rescues || 0) < MAX_RESCUES) {
          this.recordPlayback('copy-mismatch', session, { duration: Math.round(best.d), expected: Math.round(session.expect.d) });
          // Its other servers carry the same wrong film: straight to the next site.
          session.queue = [];
          await this.rescue(session, session.expect.at); return;
        }
      }
      if (best && Date.now() - (session.sampledAt || 0) >= 10000) {
        session.sampledAt = Date.now();
        const safety = { closes: results.reduce((sum, frame) => sum + (frame.blockedCloses || 0), 0), heapMB: Math.max(0, ...results.map(frame => frame.heapMB || 0)) };
        if (safety?.closes > (session.blockedCloses || 0)) this.recordPlayback('player-exit-blocked', session, { reason: 'script-close', count: safety.closes });
        if (safety) session.blockedCloses = safety.closes;
        this.sampleTVMemory(session).catch(() => {});
        const tv = session.tvMemory;
        const sample = { seconds: Math.round(best.t), duration: best.d, ready: best.ready, network: best.network, mediaError: best.mediaError, bufferAhead: Math.round(best.bufferAhead || 0), paused: best.paused, frameCount: results.length, heapMB: safety?.heapMB || 0,
          ...(tv ? { tvAvailMB: tv.availMB, tvSwapFreeMB: tv.swapFreeMB, tvCmaFreeMB: tv.cmaFreeMB, tvWebMB: tv.webMB } : {}) };
        session.samples = [...(session.samples || []), sample].slice(-12);
      }
      if (session.resumePending && best) {
        if (Date.now() > session.resumePending.until || best.paused) {
          this.recordPlayback('resume-unconfirmed', session); session.resumePending = null;
        } else {
          for (const { id, sessionId } of await this.playerContexts()) {
            if (this.session !== session || this.stopped) return;
            if (await this.evaluateWithGesture(seekSource(session.resumePending.at, session.resumePending.duration || best.d), id, sessionId).catch(() => false) === true) {
              session.resumePending = null; return;
            }
          }
          return;
        }
      }
      if (session.recoveryCheck && best && !best.paused && best.t > session.recoveryCheck.t + 0.5) {
        this.recordPlayback('recovery-advancing', session, { seconds: best.t }); session.recoveryCheck = null;
      }
      if (best) { session.missingSince = 0; }
      else if (session.phase === 'playing' && !session.card && !session.lastPaused) {
        session.missingSince ||= Date.now();
        if (Date.now() - session.missingSince > this.midStall && (session.rescues || 0) < MAX_RESCUES) {
          this.recordPlayback('video-missing', session);
          await this.rescue(session, session.position?.t || 0); return;
        }
      }
      if (best?.mediaError && !session.mediaErrorLogged) {
        session.mediaErrorLogged = true; this.recordPlayback('media-error', session, best);
      } else if (best && !best.mediaError) session.mediaErrorLogged = false;
      if (best && Date.now() - session.lastSave > SAVE_EVERY) {
        session.lastSave = Date.now();
        this.library.progress(session.key, session.item.url, best.t, best.d);
      }
      session.position = best ? { t: best.t, d: best.d } : session.position;
      if (session.phase === 'playing' && best) {
        // Two minutes before the end the next episode's player is looked up, so «Siguiente»
        // does not depend on the site answering at that very moment.
        if (!session.nextPrepared && !best.paused && best.d > 300 && best.d - best.t <= NEXT_PREPARE && session.next && this.catalog.resolve) {
          session.nextPrepared = true;
          const current = (session.versions || []).find(version => version.id === session.version);
          Promise.resolve(session.next).then(next => next?.url && this.session === session
            ? this.catalog.resolve({ ...session.item, url: next.url, episode: next.episode || null, isShow: false }, current ? { version: current.id, kind: current.kind } : {}) : null)
            .then(found => found && this.recordPlayback('next-prepared', session), () => {});
        }
        const tail = !best.paused && best.d - best.t <= 30;
        if (!tail) session.endStall = null;
        else if (!session.endStall || best.t > session.endStall.t + 0.5) session.endStall = { t: best.t, since: Date.now() };
        const ended = best.ended || (!this.isUserPaused(session) && (best.t >= best.d - END_MARGIN || (tail && Date.now() - session.endStall.since > this.endStall)));
        if (ended && session.card?.kind !== 'end') await this.showEndCard(session);
        // Rewound from the card: back to watching.
        else if (session.card?.kind === 'end' && !ended && best.t < best.d - 15) await this.hideEndCard(session);
        // Every paused feature gets controls, including films with one language.
        if (!ended) {
          if (best.paused && !best.mediaError && best.t > 1) {
            session.pausedSince ||= Date.now();
            if (!session.card && Date.now() - session.pausedSince > this.pauseDelay) await this.showPauseCard(session);
          } else {
            session.pausedSince = 0;
            if (['pause', 'versions', 'servers'].includes(session.card?.kind)) await this.hideEndCard(session);
          }
        }
      }
      // In the middle of the video, a server that stops advancing (and was not paused) is
      // swapped for the next one or another site, resuming at the same second.
      if (session.phase === 'playing' && best && !session.card && best.t >= 15 && best.d - best.t > 30) {
        const mid = session.midStall;
        if (this.isUserPaused(session) || !mid || Math.abs(best.t - mid.t) > 0.5) session.midStall = { t: best.t, since: Date.now() };
        else if (Date.now() - mid.since > this.midStall && (session.rescues || 0) < MAX_RESCUES) { this.recordPlayback('video-stalled', session, best); await this.rescue(session, best.t); return; }
      }
      const shown = results.flatMap(frame => frame.videos);
      const starved = shown.length > 0 && shown.every(video => !video.ready && !(video.t > 0));
      let limit = session.queue?.length || session.leftover?.queue?.length ? (session.sawVideo ? this.serverTimeout : Math.min(this.serverTimeout, this.emptyTimeout)) : this.startTimeout;
      if (starved) limit = Math.min(limit, this.starvedTimeout);
      if (!this.isUserPaused(session) && session.phase === 'opening' && Date.now() - session.opened > limit && !session.position) {
        session.failReason = starved ? `el vídeo no recibió datos en ${Math.round(limit / 1000)} s` : session.sawVideo ? `el vídeo apareció pero no avanzó en ${Math.round(limit / 1000)} s` : `sin vídeo en la página tras ${Math.round(limit / 1000)} s`;
        if (await this.serverFailed(session)) return;
        // Leave the page usable: the owner can pick another server with the remote.
        session.phase = 'manual'; session.error = 'No se pudo iniciar solo';
        this.recordPlayback('attempt-failed', session, { reason: 'ningún servidor arrancó solo' });
        this.recordPlayback('start-timeout', session);
        await this.curtain(`window.__holyCurtain&&(__holyCurtain.say('No arrancó solo. Elige un servidor con el control.'),setTimeout(()=>__holyCurtain.hide(),2500))`);
        await this.dropCurtainScript();
        await this.status();
      }
    } finally { this.watching = false; }
  }
  // This server did not start. Order: two servers of a site, then the same title on another
  // site, then the first site's remaining servers. False when nothing is left.
  async serverFailed(session) {
    if (this.isUserPaused(session)) { this.resetStallClocks(session); return true; }
    if (this.session !== session || this.stopped) return true;
    this.recordPlayback('server-failed', session);
    session.failReason = '';
    if (session.queue?.length && session.siteServers >= SITE_TRIES && !session.leftover && this.catalog.elsewhere) {
      const leftover = { queue: session.queue, referrer: session.referrer, item: session.item, site: session.site, key: session.key };
      session.queue = [];
      if (await this.nextSite(session)) { session.leftover = leftover; return true; }
      if (this.session !== session) return true;
      session.queue = leftover.queue;
    }
    if (session.queue?.length) { await this.nextServer(session); return true; }
    if (await this.nextVersion(session)) return true;
    if (this.session !== session) return true;
    if (await this.nextSite(session)) return true;
    if (this.session !== session) return true;
    if (session.leftover?.queue?.length) {
      const back = session.leftover;
      session.leftover = { queue: [] };
      Object.assign(session, { queue: back.queue, serverChoices: [...back.queue], referrer: back.referrer, item: back.item, site: back.site, key: back.key });
      await this.nextServer(session);
      return true;
    }
    return false;
  }
  async rescue(session, at) {
    if (this.isUserPaused(session)) { this.resetStallClocks(session); return; }
    if (this.session !== session || this.stopped || (session.rescues || 0) >= MAX_RESCUES) return;
    session.rescues = (session.rescues || 0) + 1;
    this.recordPlayback('recovery-attempt', session, { seconds: at });
    session.midStall = null;
    session.recoveryCheck = { t: at };
    session.forceResume = session.resumeAt = Math.max(0, at - 5);
    this.library.progress(session.key, session.item.url, at, session.position?.d || 0);
    this.errors.push({ phase: 'rescue', error: `atascado en ${Math.round(at)} s` });
    if (session.queue?.length) { await this.nextServer(session); return; }
    if (await this.nextSite(session)) return;
    if (this.session !== session || this.stopped) return;
    // One reload of this server when no alternative exists, preserving the episode position.
    if (!session.reloaded && /^https?:/.test(session.target || '')) {
      session.reloaded = true;
      this.recordPlayback('recovery-reload', session);
      await this.openServer(session, session.target); return;
    }
    session.rescues = MAX_RESCUES;
    this.recordPlayback('recovery-exhausted', session);
  }
  async started(session, expectedDuration = session.position?.d || 0) {
    if (this.session !== session || this.stopped) return;
    session.phase = 'playing'; session.playingAt = Date.now(); session.lastSave = Date.now();
    this.recordPlayback(session.rescues ? 'recovery-started' : 'playback-started', session);
    // The next episode is looked up now, so the end card has it at once.
    if (session.item.kind !== 'movie' && this.catalog.next) session.next = this.catalog.next(session.item).catch(() => null);
    await this.dropCurtainScript();
    if (this.session !== session || this.stopped) return;
    if (this.mainContext) await this.cdp.evaluate(theaterSource, this.mainContext).catch(() => false);
    if (this.session !== session || this.stopped) return;
    if (session.resumeAt > 0) {
      session.resumePending = { at: session.resumeAt, duration: expectedDuration, until: Date.now() + 15000 };
      for (const { id, sessionId } of await this.playerContexts()) {
        if (this.session !== session || this.stopped) return;
        if (await this.evaluateWithGesture(seekSource(session.resumeAt, expectedDuration), id, sessionId).catch(() => false) === true) { session.resumePending = null; break; }
      }
    }
    if (this.session !== session || this.stopped) return;
    session.forceResume = 0;
    await this.curtain('if(window.__holyCurtain)__holyCurtain.hide();else document.querySelectorAll("holy-curtain").forEach(node=>node.remove())');
    await this.status();
  }
  async curtain(expression) {
    await Promise.all([...this.remoteContexts].map(id => this.cdp.evaluate(expression, id).catch(() => {})));
  }
  async installCurtain(session, source) {
    if (this.session !== session || this.stopped) return false;
    const { identifier } = await this.cdp.call('Page.addScriptToEvaluateOnNewDocument', { source, worldName: this.toolbarWorld });
    if (this.session !== session || this.stopped) {
      if (identifier) await this.cdp.call('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {});
      return false;
    }
    this.curtainScript = identifier;
    return true;
  }
  async dropCurtainScript() {
    const identifier = this.curtainScript;
    this.curtainScript = null;
    if (identifier) await this.cdp.call('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {});
  }
  // The end of a title: an episode offers the next one and plays it after a countdown
  // unless the owner moves away; a film offers «Volver al inicio» and similar films.
  async showEndCard(session) {
    const card = session.card = { kind: 'end', focus: 0, options: [{ action: 'home' }], timer: null };
    const item = session.item;
    let data;
    if (item.kind !== 'movie' && (item.show || item.episode)) {
      const pending = session.next || (this.catalog.next ? this.catalog.next(item) : null);
      const next = pending ? await Promise.resolve(pending).catch(() => null) : null;
      if (this.session !== session || session.card !== card) return;
      if (next?.url) {
        const nextItem = { ...item, url: next.url, episode: next.episode || null, subtitle: next.label, backdrop: next.still || item.backdrop || '', isShow: false };
        card.options = [{ action: 'play', item: nextItem }, { action: 'episodes' }];
        card.timer = setTimeout(() => this.chooseCard(session, 0).catch(error => this.errors.push({ phase: 'next', error: error.message })), this.nextDelay);
        data = { mode: 'next', title: item.title, next: next.label, image: this.picture(next.still || item.backdrop || item.poster || ''), seconds: Math.round(this.nextDelay / 1000) };
      } else { card.options = [{ action: 'episodes' }]; data = { mode: 'last', title: item.title }; }
    } else {
      const similar = this.catalog.similar?.(item, this.library, 4) || [];
      card.options.push(...similar.map(other => ({ action: 'play', item: other })));
      data = { mode: 'movie', title: item.title, options: similar.map(other => ({ title: other.title, poster: other.poster, match: other.match || 0 })) };
    }
    await this.curtain(endCardSource(data));
    await this.curtain(cardFlagSource(true));
  }
  // Paused video: the title and where it stopped at the top, and below «Seguir viendo» (lit, so
  // OK resumes as the player would), the previous and next episodes, language, server and the
  // episode list. ↓ hands the arrows back to the player. It goes away when the video plays again.
  async showPauseCard(session) {
    const keep = session.card?.kind === 'pause' ? session.card.focus : 0;
    const card = session.card = { kind: 'pause', focus: keep, options: [{ action: 'resume' }], timer: null };
    const item = session.item;
    const series = episodic(item);
    // The previous and next episodes can need the site's whole list (One Pace: a 5 MB page):
    // the panel never waits for them more than a moment; they are added when they arrive.
    const lookup = session.neighbours ? Promise.resolve(session.neighbours) : series ? Promise.all([
      this.catalog.previous ? this.catalog.previous(item).catch(() => null) : null,
      Promise.resolve(session.next || (this.catalog.next ? this.catalog.next(item) : null)).catch(() => null)
    ]) : Promise.resolve([null, null]);
    const quick = await Promise.race([lookup, new Promise(resolve => setTimeout(resolve, this.neighbourWait ?? 400, null))]);
    if (this.session !== session || session.card !== card) return;
    if (quick) session.neighbours = quick;
    else lookup.then(found => {
      session.neighbours = found;
      if (this.session === session && session.card === card && found.some(Boolean)) return this.showPauseCard(session);
    }).catch(() => {});
    const [previous, next] = quick || [null, null];
    // The next episode keeps the language being watched (by id, else by kind).
    const current = (session.versions || []).find(version => version.id === session.version);
    const episode = (other, entry) => ({ ...item, url: entry.url, episode: entry.episode || null, subtitle: entry.label, backdrop: entry.still || item.backdrop || '', isShow: false, ...(current ? { version: current.id, versionKind: current.kind } : {}) });
    const buttons = [{ label: 'Seguir viendo', icon: 'play' }];
    if (previous?.url) { card.options.push({ action: 'play', item: episode(item, previous) }); buttons.push({ label: 'Anterior', detail: previous.label, icon: 'previous' }); }
    if (next?.url) { card.options.push({ action: 'play', item: episode(item, next) }); buttons.push({ label: 'Siguiente', detail: next.label, icon: 'next', image: this.picture(next.still || '') }); }
    if ((session.versions || []).length > 1) { card.options.push({ action: 'versions' }); buttons.push({ label: 'Idioma', detail: current?.label || '', icon: 'language' }); }
    if ((session.serverChoices || []).length > 1) { card.options.push({ action: 'servers' }); buttons.push({ label: 'Servidor', detail: this.serverLabel(session.target), icon: 'server' }); }
    if (series) { card.options.push({ action: 'episodes' }); buttons.push({ label: 'Capítulos', detail: 'Ver la lista completa', icon: 'list' }); }
    card.focus = Math.min(card.focus, card.options.length - 1);
    const at = session.position || {};
    await this.curtain(endCardSource({ mode: 'pause', title: item.title, next: item.subtitle || (item.episode ? 'Episodio ' + item.episode : ''), buttons, start: card.focus, at: at.t || 0, duration: at.d || 0 }));
    await this.curtain(cardFlagSource(card.focus >= 0 ? true : 'menu'));
    // A backend restart/handoff retains the video, but not signed server URLs.
    // Recover choices from its source in the background; never delay the panel.
    if (session.adopted && !session.pauseMetadataLoading && !session.pauseMetadataLoaded && this.catalog.resolve) {
      session.pauseMetadataLoading = true;
      const item = session.item, target = session.target;
      this.catalog.resolve(item, { ...session.choice, ...(session.versionKind ? {kind:session.versionKind} : {}) }).then(resolved => {
        if (!resolved || this.session !== session || session.item !== item || session.target !== target || this.stopped) return;
        session.pauseMetadataLoaded = true;
        session.versions = resolved.versions || [];
        session.version = resolved.version || '';
        session.serverChoices = [...new Set([target, resolved.url, ...(resolved.alternatives || [])].filter(Boolean))];
        session.queue = session.serverChoices.filter(url => url !== target);
        if (session.card === card) return this.showPauseCard(session);
      }).catch(() => {}).finally(() => { session.pauseMetadataLoading = false; });
    }
  }
  // The languages this episode has: pick one and it restarts here, at the same second.
  async showVersionsCard(session) {
    const versions = session.versions || [];
    if (versions.length < 2) return;
    const start = Math.max(0, versions.findIndex(version => version.id === session.version));
    const card = session.card = { kind: 'versions', focus: start, options: versions.map(version => ({ action: 'version', version })), timer: null };
    await this.curtain(endCardSource({ mode: 'pause', kicker: 'IDIOMA', hint: '← → para elegir · OK para cambiar · Atrás para volver', start,
      title: session.item.title, next: session.item.subtitle || (session.item.episode ? 'Episodio ' + session.item.episode : ''),
      buttons: versions.map(version => ({ label: version.label, detail: version.id === session.version ? 'Ahora' : '', icon: 'language' })) }));
    await this.curtain(cardFlagSource(true));
  }
  // A site's picture through Holy's own image proxy: onepace.net refuses its pictures to other
  // pages (403 from pixeldrain's), and the proxy also keeps them cached.
  picture(url, width = 400) {
    if (!/^https:\/\//.test(String(url || ''))) return '';
    try { return /^https?:$/.test(new URL(this.home).protocol) ? new URL('/holy-api/img?u=' + encodeURIComponent(url) + (width ? '&w=' + width : ''), this.home).href : url; } catch { return url; }
  }
  serverLabel(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'Servidor'; }
  }
  async showServersCard(session) {
    const servers = session.serverChoices || [];
    if (this.session !== session || servers.length < 2) return;
    const start = Math.max(0, servers.indexOf(session.target));
    session.card = { kind: 'servers', focus: start, options: servers.map(url => ({ action: 'server', url })), timer: null };
    await this.curtain(endCardSource({ mode: 'pause', kicker: 'SERVIDOR', hint: '← → para elegir · OK para cambiar · Atrás para volver', start,
      title: session.item.title, next: session.item.subtitle || '',
      buttons: servers.map((url, index) => ({ label: this.serverLabel(url), detail: url === session.target ? 'Ahora' : 'Servidor ' + (index + 1), icon: 'server' })) }));
    await this.curtain(cardFlagSource(true));
  }
  async switchServer(session, url) {
    if (this.session !== session || !session.serverChoices?.includes(url)) return;
    if (url === session.target) return this.resumeVideo(session);
    const at = session.position?.t || 0;
    if (at > 1) this.library.progress(session.key, session.item.url, at, session.position?.d || 0);
    session.forceResume = session.resumeAt = at;
    // Only alternatives of this copy and language; automatic recovery keeps the others.
    session.queue = session.serverChoices.filter(other => other !== url);
    session.servers = (session.servers || 0) + 1;
    session.siteServers = (session.siteServers || 0) + 1;
    session.sawVideo = false;
    if (!await this.installCurtain(session, curtainSource({ homes:[this.home,this.packagedHome,...this.homeAliases], title: session.item.title,
      backdrop: session.item.backdrop || session.item.poster || '', message: 'Cambiando de servidor…' }))) return;
    await this.openServer(session, url);
  }
  async switchVersion(session, version) {
    this.library.setLanguage?.(session.item, version);
    if (version.id === session.version) return this.resumeVideo(session);
    const at = session.position?.t || 0;
    if (at > 1) this.library.progress(session.key, session.item.url, at, session.position?.d || 0);
    await this.play({ ...session.item, version: version.id, versionKind: version.kind });
  }
  async resumeVideo(session) {
    if (this.session !== session || this.stopped) return;
    await this.hideEndCard(session);
    const play = resumeSource(session.position?.d || 0);
    for (const { id, sessionId } of await this.playerContexts()) {
      if (this.session !== session || this.stopped) return;
      if (await this.evaluateWithGesture(play, id, sessionId).catch(() => false) === true) break;
    }
  }
  async hideEndCard(session) {
    clearTimeout(session.card?.timer);
    session.card = null;
    await this.curtain(cardFlagSource(false));
  }
  // OK and the arrows (or a click) on the end card. Moving away from «next» stops its countdown.
  async cardInput(command) {
    const session = this.session;
    const card = session?.card;
    if (!card) return;
    if (Number.isInteger(command.choose)) return this.chooseCard(session, command.choose);
    // The pointer lit an option: OK (and the arrows) go on from there.
    if (Number.isInteger(command.focus)) {
      if (command.focus < 0 || command.focus >= card.options.length) return;
      if (card.kind === 'pause' && card.focus < 0) await this.curtain(cardFlagSource(true));
      card.focus = command.focus;
      if (card.timer) { clearTimeout(card.timer); card.timer = null; }
      return;
    }
    // The pause panel starts unfocused (OK and the arrows stay with the player): ↑ enters it,
    // ↓ leaves it; inside, ← → move and OK chooses.
    if (card.kind === 'pause') {
      if (card.focus < 0) { if (command.key === 38) { card.focus = 0; await this.curtain(cardFlagSource(true)); await this.curtain('window.__holyEnd&&__holyEnd.focus(0,true)'); } return; }
      if (command.key === 40) { card.focus = -1; await this.curtain(cardFlagSource('menu')); await this.curtain('window.__holyEnd&&__holyEnd.focus(-1,true)'); return; }
      if (command.key === 38) return;
    }
    if (command.key === 13) return this.chooseCard(session, card.focus);
    const step = { 37: -1, 38: -1, 39: 1, 40: 1 }[command.key];
    if (!step) return;
    card.focus = Math.max(0, Math.min(card.options.length - 1, card.focus + step));
    if (card.timer) { clearTimeout(card.timer); card.timer = null; }
    await this.curtain(`window.__holyEnd&&__holyEnd.focus(${card.focus},true)`);
  }
  async chooseCard(session, index) {
    const card = session.card;
    if (!card || this.session !== session) return;
    clearTimeout(card.timer);
    const option = card.options[index];
    if (!option) return;
    session.card = null;
    await this.curtain(cardFlagSource(false));
    if (option.action === 'play') return this.play(option.item);
    if (option.action === 'resume') return this.resumeVideo(session);
    if (option.action === 'versions') { session.card = null; return this.showVersionsCard(session); }
    if (option.action === 'servers') return this.showServersCard(session);
    if (option.action === 'server') return this.switchServer(session, option.url);
    if (option.action === 'version') return this.switchVersion(session, option.version);
    if (option.action === 'episodes' && session.item?.show) return this.toEpisodes(session.item);
    return this.command({ action: 'home' });
  }
  // Saves the last position before leaving the player.
  async endSession(cancelPending = true, {waitForPage = true} = {}) {
    if (cancelPending) this.sessionToken = (this.sessionToken || 0) + 1;
    const session = this.session;
    this.session = null;
    if (session) {
      clearTimeout(session.card?.timer);
      if (session.position && session.phase === 'playing') this.library.progress(session.key, session.item.url, session.position.t, session.position.d);
    }
    const cleanup = [this.dropCurtainScript()];
    if(session&&!this.preservePlayback&&(waitForPage||this.mainContext))cleanup.push(this.cdp.evaluate(clearDescriptorSource(this.toolbarWorld), this.mainContext || undefined).catch(()=>{}));
    if (waitForPage) await Promise.all(cleanup);
  }
  async stop() {
    await this.publishPlayback();
    this.preservePlayback=true;
    this.stopped = true;
    clearInterval(this.watchTimer);
    clearInterval(this.heartbeatTimer);
    await this.endSession().catch(() => {});
    for (const [sessionId, child] of this.childSessions) if (child.safetyScript) await this.cdp.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: child.safetyScript }, sessionId).catch(() => {});
    if (this.safetyScript) await this.cdp.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.safetyScript }).catch(() => {});
    if (this.remoteScript) await this.cdp.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.remoteScript }).catch(() => {});
    if (this.homeBootScript) await this.cdp.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.homeBootScript }).catch(() => {});
    await super.stop();
  }
}
