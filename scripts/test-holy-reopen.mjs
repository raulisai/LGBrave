// The TV closing Holy in the middle of a healthy video (target_closed, 24/11–08/12): reopened
// once and continued, never after the owner left, switched apps, paused or switched the TV off.
import assert from 'node:assert/strict';
import {LabRuntime, LAUNCH_HOLY, REOPEN} from './lab-runtime.mjs';
import {HolyBridge, recoverableClose, closeVerdict, SEEN_FRESH, HIDDEN_GRACE, parseTVMemory, TV_MEMORY_COMMAND} from './holy/holy-bridge.mjs';
import {autoplaySource} from './holy/page-scripts.mjs';

let passed = 0;
const check = async (name, fn) => { try { await fn(); passed++; } catch (error) { console.error('FAIL ' + name); throw error; } };
const item = {title:'Dragon Ball Super', url:'https://jkanime.net/dragon-ball-super/9/', source:'jkanime', kind:'anime', show:'https://jkanime.net/dragon-ball-super/'};
const playingSession = (now, extra = {}) => {
  const session = {phase:'playing', item, choice:{version:'sub', kind:'sub'}, seen:{at:now - 1000, playing:true, hidden:false, t:791, d:1397}, ...extra};
  if (!('shown' in extra) && session.seen?.playing && !session.seen.hidden) session.shown = session.seen;
  return session;
};

await check('A close is undone unless the owner left, paused, hid the app or reached the credits', () => {
  const now = 1_000_000;
  assert.equal(recoverableClose(playingSession(now), 'target_closed', {now}), true);
  assert.equal(recoverableClose(playingSession(now), 'render_process_gone', {now}), false);
  assert.equal(recoverableClose(playingSession(now), 'target_closed', {now, exiting:true}), false);
  // City Hunter 13/12 and 14/12: the TV closed Holy while the chosen episode was still opening.
  assert.equal(recoverableClose(playingSession(now, {phase:'opening', seen:null, shown:null}), 'target_closed', {now}), true, 'opening');
  assert.equal(recoverableClose(playingSession(now, {phase:'resolving', seen:null, shown:null}), 'target_closed', {now}), true, 'resolving');
  assert.equal(closeVerdict(playingSession(now, {phase:'opening', seen:{at:now - 500, playing:false, hidden:true, t:0, d:0}, shown:null}), 'target_closed', {now}), 'hidden', 'opening behind another app');
  assert.equal(closeVerdict(playingSession(now, {phase:'failed'}), 'target_closed', {now}), 'phase');
  assert.equal(closeVerdict(playingSession(now, {userPaused:true}), 'target_closed', {now}), 'paused');
  assert.equal(recoverableClose(playingSession(now, {seen:{at:now - 1000, playing:false, hidden:false, t:791, d:1397}}), 'target_closed', {now}), false, 'paused');
  assert.equal(recoverableClose(playingSession(now, {seen:{at:now - 1000, playing:true, hidden:true, t:791, d:1397}}), 'target_closed', {now}), false, 'behind another app');
  assert.equal(closeVerdict(playingSession(now, {seen:{at:now - 1000, playing:false, hidden:true, t:791, d:1397}, shown:{at:now - 60000, playing:true, hidden:false, t:740, d:1397}}), 'target_closed', {now}), 'hidden', 'Home pressed a minute ago');
  // Mr. Robot 10/12: the TV hides the page as it closes it; the video was on screen a moment before.
  assert.equal(recoverableClose(playingSession(now, {seen:{at:now - 500, playing:false, hidden:true, t:792, d:1397}, shown:{at:now - 1500, playing:true, hidden:false, t:791, d:1397}}), 'target_closed', {now}), true, 'hidden while closing');
  assert.equal(recoverableClose(playingSession(now, {seen:{at:now - 500, playing:true, hidden:true, t:792, d:1397}, shown:{at:now - HIDDEN_GRACE - 1, playing:true, hidden:false, t:788, d:1397}}), 'target_closed', {now}), false, 'hidden too long');
  assert.equal(closeVerdict(playingSession(now, {seen:null, shown:null}), 'target_closed', {now}), 'unseen');
  // City Hunter 13/12: closed while Holy moved a stuck video to another server (last frame 30 s old).
  assert.equal(recoverableClose(playingSession(now, {seen:{at:now - 30000, playing:true, hidden:false, t:82, d:3853}}), 'target_closed', {now}), true, 'during a rescue');
  assert.equal(closeVerdict(playingSession(now, {seen:{at:now - 30000, playing:false, hidden:false, t:82, d:3853}}), 'target_closed', {now}), '', 'old paused frame is not a pause now');
  assert.equal(recoverableClose(playingSession(now, {seen:{at:now - 1000, playing:true, hidden:false, t:1370, d:1397}}), 'target_closed', {now}), false, 'credits');
  assert.equal(recoverableClose(playingSession(now, {item:{...item, url:'http://x/'}}), 'target_closed', {now}), false);
});

await check('The video probe reports whether the page is hidden', () => {
  assert.match(autoplaySource({passive:true}), /hidden: document\.hidden === true/);
});

// A runtime whose TV answers, with Holy closed until `open` lists it.
const holyTarget = id => ({id, description:'com.lgapp.holy', url:'file:///media/developer/apps/usr/palm/applications/com.lgapp.holy/index.html'});
const fixture = ({answer = '{"returnValue":true}', fail = false} = {}) => {
  let clock = 5_000_000, open = [];
  const runs = [], bridges = [];
  let lose;
  const tunnel = {endpoint:'http://127.0.0.1:1', closed:new Promise(resolve => { lose = resolve; }), close() {},
    run:async (command, timeout) => { runs.push({command, timeout}); if (fail) throw Error('La TV no respondió'); return answer; }};
  const runtime = new LabRuntime({log:() => {}, now:() => clock, selectTarget:targets => targets.find(target => ['com.lgapp.holy','com.lgapp.lab'].includes(target.description)), openTunnel:async () => tunnel, targets:async () => open,
    connect:async (_endpoint, _app) => ({target:open[0], closed:new Promise(() => {}), close() {}}),
    makeBridge:(_cdp, options) => { const bridge = {options, start:async () => bridge, status:async () => {}, stop:async () => {}}; bridges.push(bridge); return bridge; }});
  return {runtime, runs, bridges, tunnel, lose:reason => lose(reason),
    advance:ms => { clock += ms; }, get now() { return clock; }, open:list => { open = list; }};
};
const incident = (at, resume = {item, version:'sub', versionKind:'sub'}) => ({at, title:item.title, reason:'target_closed', position:791, resume});

await check('Holy is reopened once, after the TV stayed on past the switch-off window', async () => {
  const f = fixture();
  await f.runtime.step();
  f.runtime.lastPlaybackIncident = incident(f.now);
  f.advance(5000); await f.runtime.step();
  assert.equal(f.runs.length, 0, 'a TV being switched off is given time to leave the network');
  f.advance(REOPEN.delay); await f.runtime.step();
  assert.deepEqual(f.runs.map(run => run.command), [LAUNCH_HOLY]);
  f.advance(3000); await f.runtime.step(); await f.runtime.step();
  assert.equal(f.runs.length, 1, 'one launch per close');
  f.open([holyTarget('h1')]); await f.runtime.step();
  assert.equal(f.bridges.at(-1).options.resume.item.url, item.url);
  assert.equal(f.bridges.at(-1).options.resume.relaunched, true);
});

await check('Closes the owner caused, or old ones, never relaunch', async () => {
  const f = fixture();
  await f.runtime.step();
  f.runtime.lastPlaybackIncident = {...incident(f.now), resume:undefined};
  f.advance(REOPEN.delay + 1000); await f.runtime.step();
  f.runtime.lastPlaybackIncident = incident(f.now - REOPEN.resume - 1000);
  await f.runtime.step();
  assert.equal(f.runs.length, 0);
  f.open([holyTarget('h2')]); await f.runtime.step();
  assert.equal(f.bridges.at(-1).options.resume, undefined, 'too late to continue by itself');
});

await check('A TV switched off or taken by another computer is not reopened', async () => {
  const f = fixture();
  await f.runtime.step();
  f.runtime.lastPlaybackIncident = incident(f.now);
  f.lose({type:'lost'}); await Promise.resolve(); await Promise.resolve();
  f.advance(REOPEN.delay + 1000); await f.runtime.step(); await f.runtime.step();
  assert.equal(f.runs.length, 0);
});

await check('A refused or failed launch is reported once and not retried', async () => {
  for (const options of [{answer:'{"returnValue":false,"errorText":"Denied"}'}, {fail:true}]) {
    const f = fixture(options);
    await f.runtime.step();
    f.runtime.lastPlaybackIncident = incident(f.now);
    f.advance(REOPEN.delay + 1); await f.runtime.step(); await f.runtime.step();
    assert.equal(f.runs.length, 1);
    assert.deepEqual(f.runtime.reopens, []);
  }
});

await check('A TV that keeps closing Holy is reopened at most twice in 15 minutes', async () => {
  const f = fixture();
  await f.runtime.step();
  for (let n = 0; n < 3; n++) {
    f.runtime.lastPlaybackIncident = incident(f.now);
    f.advance(REOPEN.delay + 1); await f.runtime.step();
    f.advance(60000);
  }
  assert.equal(f.runs.length, 2);
  f.advance(REOPEN.span);
  f.runtime.lastPlaybackIncident = incident(f.now);
  f.advance(REOPEN.delay + 1); await f.runtime.step();
  assert.equal(f.runs.length, 3);
});

await check('Holy reopened by the owner right away also continues the title', async () => {
  const f = fixture();
  await f.runtime.step();
  f.runtime.lastPlaybackIncident = incident(f.now);
  f.advance(9000); f.open([holyTarget('h3')]); await f.runtime.step();
  assert.equal(f.bridges.at(-1).options.resume.item.url, item.url);
  assert.equal(f.bridges.at(-1).options.resume.relaunched, undefined);
  f.advance(REOPEN.delay); await f.runtime.step();
  assert.equal(f.runs.length, 0, 'already open: no launch');
  f.open([]); await f.runtime.step(); f.open([holyTarget('h4')]); await f.runtime.step();
  assert.equal(f.bridges.at(-1).options.resume, undefined, 'continued only once');
});

await check('Luma never receives a title to continue', async () => {
  const f = fixture();
  await f.runtime.step();
  f.runtime.lastPlaybackIncident = incident(f.now);
  f.open([{id:'l1', description:'com.lgapp.lab', url:'https://example.com/'}]); await f.runtime.step();
  assert.equal(f.bridges.at(-1).options.resume, undefined);
});

// The bridge side: wait for Holy's home, then play the saved title in its language.
const bridgeLike = ({home = true, session = null, playThrows = false} = {}) => {
  const played = [], records = [];
  const self = {stopped:false, session, mainFrame:'m', frames:new Map([['m', home ? 'http://pc/holy/' : 'https://other.example/']]), resumeWait:600,
    isHome:url => url === 'http://pc/holy/',
    play:async value => { played.push(value); if (playThrows) throw Error('sin reproductor'); self.session = {item:value}; },
    recordPlayback:(event, _session, detail) => records.push({event, ...detail})};
  return {self, played, records};
};
await check('The reopened home continues the same episode and language', async () => {
  const {self, played, records} = bridgeLike();
  assert.equal(await HolyBridge.prototype.resumeAfterClose.call(self, {item, version:'sub', versionKind:'sub', relaunched:true}), true);
  assert.equal(played[0].url, item.url); assert.equal(played[0].version, 'sub'); assert.equal(played[0].versionKind, 'sub');
  assert.deepEqual(records, [{event:'resumed-after-close', reason:'relaunched'}]);
});
await check('Whatever the owner opened first is left alone', async () => {
  const busy = bridgeLike({session:{item:{url:'https://other/'}}});
  assert.equal(await HolyBridge.prototype.resumeAfterClose.call(busy.self, {item}), false);
  assert.equal(busy.played.length, 0);
  const elsewhere = bridgeLike({home:false});
  assert.equal(await HolyBridge.prototype.resumeAfterClose.call(elsewhere.self, {item}), false);
  assert.equal(elsewhere.played.length, 0);
  const none = bridgeLike();
  assert.equal(await HolyBridge.prototype.resumeAfterClose.call(none.self, null), false);
});

// The TV's memory during playback (evidence for its own closes): one read at a time, every 30 s.
await check('The TV memory read is parsed and sampled at most every 30 s', async () => {
  assert.deepEqual(parseTVMemory('MemAvailable:197 SwapFree:516 CmaFree:27 web:146'), {availMB:197, swapFreeMB:516, cmaFreeMB:27, webMB:146});
  assert.equal(parseTVMemory('Permission denied'), null);
  assert.match(TV_MEMORY_COMMAND, /\/proc\/meminfo/); assert.doesNotMatch(TV_MEMORY_COMMAND, /luna-send|kill|rm |>\s*\/(?!dev\/null)/, 'read-only');
  const answers = ['MemAvailable:180 SwapFree:500 CmaFree:30 web:150', 'MemAvailable:120 SwapFree:400 CmaFree:12 web:240', 'MemAvailable:150 SwapFree:420 CmaFree:20 web:200'];
  const calls = [];
  const self = {tvRun:async command => { calls.push(command); return answers.shift(); }, tvMemoryEvery:30000};
  const session = {};
  let clock = 1_000_000; const realNow = Date.now; Date.now = () => clock;
  try {
    await HolyBridge.prototype.sampleTVMemory.call(self, session);
    await HolyBridge.prototype.sampleTVMemory.call(self, session);
    assert.equal(calls.length, 1, 'not again within 30 s');
    clock += 30000; await HolyBridge.prototype.sampleTVMemory.call(self, session);
    clock += 30000; await HolyBridge.prototype.sampleTVMemory.call(self, session);
    assert.equal(session.tvMemory.availMB, 150); assert.equal(session.tvMemoryLow.availMB, 120, 'lowest kept');
    clock += 5000;
    const detail = HolyBridge.prototype.tvMemoryDetail.call(self, session);
    assert.deepEqual(detail, {tvAvailMB:150, tvSwapFreeMB:420, tvCmaFreeMB:20, tvWebMB:200, tvMemoryAgeS:5, tvAvailMinMB:120});
    assert.deepEqual(HolyBridge.prototype.tvMemoryDetail.call(self, {}), {});
    const failing = {tvRun:async () => { throw Error('sin TV'); }, tvMemoryEvery:30000}, quiet = {};
    for (let i = 0; i < 5; i++) { clock += 30000; await HolyBridge.prototype.sampleTVMemory.call(failing, quiet); }
    assert.equal(quiet.tvMemoryFailures, 3, 'stops after three failures');
    const none = {}; await HolyBridge.prototype.sampleTVMemory.call({tvRun:null}, none); assert.equal(none.tvMemory, undefined);
  } finally { Date.now = realNow; }
});
await check('The runtime lends the reserved session to the bridge for those reads', async () => {
  const f = fixture();
  await f.runtime.step();
  f.open([holyTarget('h5')]); await f.runtime.step();
  assert.equal(typeof f.bridges.at(-1).options.tvRun, 'function');
});

console.log(`test-holy-reopen: ${passed} correctas`);
