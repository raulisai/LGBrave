import {createProfileRecovery} from './profile-recovery.mjs';
import {RepairJournal} from './repair-journal.mjs';
import {join} from 'node:path';
import {DiagnosticLog} from '../../scripts/diagnostics.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {writeFileSync, mkdirSync} from 'node:fs';
import {LabRuntime} from '../../scripts/lab-runtime.mjs';
import {findLumaTarget} from '../../scripts/cdp.mjs';
import {BrowserBridge} from '../../scripts/browser-bridge.mjs';
import {HolyBridge} from '../../scripts/holy/holy-bridge.mjs';
import {Catalog} from '../../scripts/holy/catalog.mjs';
import {Library} from '../../scripts/holy/library.mjs';
import {startServer} from '../../scripts/holy/server.mjs';
import {createDoctor} from '../../scripts/holy/doctor.mjs';
import {latestPlaybackExit} from '../../scripts/holy/playback-log.mjs';
import {createAutostart} from '../../scripts/holy/autostart.mjs';
import {lanAddress, tvAddress, config, ROOT,lumaOrigin,userDataContext,localName} from './desktop-config.mjs';
import {localTvFinder} from './tv-discovery.mjs';
import {acquireRuntimeLock} from '../../scripts/runtime-lock.mjs';
import {FilterUpdates} from '../../scripts/filter-updates.mjs';
import {installCrashGuard} from '../../scripts/crash-guard.mjs';
import {SiteRegistry} from '../../scripts/holy/site-registry.mjs';
import {Preferences} from '../../scripts/preferences.mjs';
import {ProfileState} from './profile-state.mjs';
import {PeerSync,syncSettingsFile} from './peer-sync.mjs';
import {adoptPackagedSettings,currentPackage} from './app-package.mjs';
import {connectSession} from '../../scripts/inspector-tunnel.mjs';
import {openInspectorTunnel} from '../../scripts/inspector-tunnel.mjs';
import {busyPorts, describeBusy} from './port-check.mjs';
import {createReturnPathCheck} from './return-path.mjs';
import {PORT} from '../../scripts/holy/config.mjs';
import {cachedTVHome,pullTVHome,describeHome} from '../../scripts/holy/home-version.mjs';
import {readFileSync as readText} from 'node:fs';

process.chdir(ROOT);
const diagnostics=new DiagnosticLog();
installCrashGuard(console.log,diagnostics);
diagnostics.event('service','started');
const recovery=createProfileRecovery({diagnostics});
try{recovery.restore();recovery.capture();}catch(error){diagnostics.event('profile','recovery-error',{error},'error');}
const appPackage=currentPackage();
if(appPackage)diagnostics.event('service','inside-app-package',{source:appPackage},'warn');
// Another local runtime, or another program on the service's ports (which would make it crash
// in a loop): say which, and let the supervisor try again later (exit 2 = conflict).
async function conflict(error) {
  console.error(error); diagnostics.event('service','conflict',{error},'warn');
  if (process.send) await new Promise(resolve => process.send({type:'status', status:{state:'conflict', error, pid:process.pid}}, resolve));
  process.exit(2);
}
let release;
try { release = acquireRuntimeLock(); }
catch (error) { await conflict(`${error.message} Detén npm run lab u otra copia del servicio; se reintentará cada 30 s.`); }
const busy = process.env.LUMA_OFFLINE_TEST === '1' ? [] : await busyPorts();
if (busy.length) { release(); await conflict(describeBusy(busy)); }
const library = new Library();
const preferences=new Preferences();
const profiles=new ProfileState({preferences,library,diagnostics});
try{const source=adoptPackagedSettings(syncSettingsFile(),join('HolyLuma','peer-sync.json'),saved=>/^[a-f0-9]{64}$/.test(saved?.key||''));if(source)diagnostics.event('profile','sync-settings-adopted',{source});}
catch(error){diagnostics.event('profile','recovery-error',{error},'error');}
const peerSync=process.env.LUMA_OFFLINE_TEST==='1'?null:new PeerSync({library,host:lanAddress,peers:()=>config().peers,device:()=>config().device,connect:connectSession,diagnostics});
let activeStore;
// The TV returns to this computer's Holy screen after each video: serve the newest one, this
// build or the TV's installed copy (a Mac with a newer Holy installed it), never an older one.
const HOME_CACHE=join(ROOT,'.local','tv-holy');
const localVersion=(()=>{try{return JSON.parse(readText(join(ROOT,'package.json'),'utf8')).version||'';}catch{return '';}})();
let tvHome=process.env.LUMA_OFFLINE_TEST==='1'?null:cachedTVHome(HOME_CACHE,localVersion);
let homeInfo={local:localVersion,tv:tvHome?.version||'',served:tvHome?.version||localVersion,adopted:!!tvHome};
const homeRoot=()=>tvHome?.root||'dist-holy';
async function adoptTVHome(){
  const session=await connectSession(config().device);
  try{
    const sftp=await new Promise((resolve,reject)=>session.ssh.sftp((error,client)=>error?reject(error):resolve(client)));
    const result=await pullTVHome({sftp,dir:HOME_CACHE,local:localVersion});
    if(!result.tv)return;
    const next=result.adopted?{version:result.tv,root:result.root}:null;
    if((next?.version||'')!==(tvHome?.version||'')||!homeInfo.tv)diagnostics.event('holy','home-version',{source:next?'tv':'local',version:next?.version||localVersion,tv:result.tv,local:localVersion},next?'warn':'info');
    tvHome=next;homeInfo={local:localVersion,tv:result.tv,served:next?.version||localVersion,adopted:!!next};
  }finally{try{session.ssh.end();}catch{/* Already closed. */}}
}
const catalog =new Catalog({log:console.log,diagnostics,sites:new SiteRegistry()});
if (process.env.LUMA_OFFLINE_TEST !== '1') catalog.start(console.log);
// What was watched without genres gets them from the catalogue or its page, so it counts toward taste.
const fillGenres=()=>library.fillGenres(item=>catalog.genresFor(item)).then(count=>{if(count)diagnostics.event('library','genres-filled',{count});},error=>diagnostics.event('library','genres-error',{error},'warn'));
const genresTimer=process.env.LUMA_OFFLINE_TEST==='1'?null:setInterval(fillGenres,10*60000);genresTimer?.unref();
if(genresTimer)setTimeout(fillGenres,30000).unref();
const runtime = new LabRuntime({
  openTunnel:async()=>{
    const tunnel=await openInspectorTunnel();
    if(tunnel.profile){
      activeStore=tunnel.profile;
      await profiles.connect(tunnel.profile);
      tunnel.closed.then(()=>{if(activeStore===tunnel.profile){activeStore=null;profiles.disconnect();}});
    }
    // Before the bridge attaches, so the first return already lands on the newest screen.
    let homeTimer;
    await Promise.race([adoptTVHome(),new Promise(resolve=>{homeTimer=setTimeout(resolve,8000);})])
      .catch(error=>diagnostics.event('holy','home-version-error',{error},'warn')).finally(()=>clearTimeout(homeTimer));
    return tunnel;
  },
  selectTarget: targets => findLumaTarget(targets, 'com.lgapp.holy') || findLumaTarget(targets),
  makeBridge: (cdp, options) => options.target.description === 'com.lgapp.holy' || options.target.url?.includes('/com.lgapp.holy/')
    ? new HolyBridge(cdp, {...options, catalog, library,preferences,diagnostics,hostName:localName()}) : new BrowserBridge(cdp, {...options,preferences,diagnostics,home:lumaOrigin()+'/luma-home/'})
});
const startedAddress = lanAddress();
// The router can give the TV another IP; find it again (only the TV that takes this computer's key).
const tvFinder = localTvFinder({log:(event,data)=>diagnostics.event('connection',event,data,event==='tv-moved'?'warn':'info')});
const tvMoved=result=>{if(result?.found){runtime.lastError=`La TV cambió de IP (${result.from} → ${result.found}); se reconecta sola.${result.tip||''}`;try{wakeLoop();}catch{/* Loop not started yet: it reads the new address when it does. */}}return result;};
// Holy on the TV also needs the way back (TV → this computer); outgoing SSH/CDP alone cannot show it.
const returnPath=createReturnPathCheck({host:lanAddress,port:PORT});
let reportedReturn='';
const checkReturnPath=()=>{
  const run=runtime.tunnel?.run;
  if(process.env.LUMA_OFFLINE_TEST==='1'||!run||!['connected','waiting'].includes(runtime.state)||!returnPath.due(run))return;
  returnPath.check(run).then(result=>{
    const key=[result.ok,result.code].join('|');
    if(key===reportedReturn)return;reportedReturn=key;
    diagnostics.event('connection','return-path',{state:result.ok===true?'ok':result.ok===false?'blocked':'unknown',code:result.code,...(result.hint?{error:{message:result.hint}}:{})},result.ok===false?'warn':'info');
    if(result.ok===false)console.log(result.hint);
  }).catch(()=>{});
};
const doctorBudget=new RepairJournal({file:join(ROOT,'.local','doctor-state.json')});
const doctor = createDoctor({catalog, library, runtime, findTv:()=>tvFinder.search().then(tvMoved), playbackIncident:()=>latestPlaybackExit(join(ROOT,'.local/logs/holy-playback.jsonl')), tv:tvAddress,profile:{inspect:recovery.inspect,restore:()=>{const unlock=acquireRuntimeLock(join(ROOT,'.local','doctor-repair.lock'));try{return recovery.restore();}finally{unlock();}}},
  reserveRepair:(action,code)=>{let unlock;try{unlock=acquireRuntimeLock(join(ROOT,'.local','doctor-repair.lock'));return doctorBudget.reserve(action,code);}catch{return{allowed:false,reason:'repair-busy'};}finally{unlock?.();}}, startedAddress, currentAddress:lanAddress,
  supervised:!!process.send, restart:() => { finish('doctor-restart').then(() => process.exit(1)); },
  autostart:createAutostart()});
const server = startServer({catalog, library, doctor, diagnostics, peerSync, root:homeRoot, tvHint:ip=>tvFinder.hint(ip)?.then(tvMoved),
  status:() => ({tv:runtime.state || 'starting', computer:lanAddress(),profile:profiles.status(),peerSync:peerSync?.status()||null})});
await import('../../scripts/fixture-server.mjs');
const updates = process.env.LUMA_OFFLINE_TEST === '1' ? null : new FilterUpdates().start();
const abort = new AbortController();
let finishing;
// Why the service stopped is in the log: a sleep, a request, the supervisor leaving or a new address.
function finish(reason = 'stopped') {
  if (finishing) return finishing;
  diagnostics.event('service','stopping',{reason});
  abort.abort(); clearInterval(statusTimer); clearInterval(genresTimer); updates?.stop();peerSync?.stop(); catalog.stop(); server.close();
  finishing = profiles.flush().catch(()=>{}).then(()=>runtime.close()).finally(() => {profiles.disconnect();release();});
  return finishing;
}
let reportedState='';
const report = () => {
  const state = runtime.state || 'starting';
  const status = {state,context:userDataContext(), app:runtime.cdp?.target.description || '', host:lanAddress(), tv:tvAddress(),
    error:runtime.lastError || '', holder:runtime.holder || '', paused:Math.max(0, Math.round((runtime.pausedUntil - Date.now()) / 1000)),
    profile:profiles.status(),peerSync:peerSync?.status()||null, updated:Date.now(), pid:process.pid, appPackage};
  status.home=homeInfo;const homeNotice=describeHome(homeInfo);if(homeNotice)status.homeNotice=homeNotice;
  const way=returnPath.status();
  if(runtime.tunnel&&['connected','waiting'].includes(state)){status.returnPath=way;if(way.ok===false&&way.hint)status.checks=[way.hint];}
  const code=runtime.lastCause||'';
  const stateKey=[state,status.app,status.error,status.profile.state,code].join('|');
  if(stateKey!==reportedState){reportedState=stateKey;diagnostics.event('connection','state',{state,error:status.error,phase:status.profile.state,code,source:status.app},status.error?'warn':'info');}
  process.send?.({type:'status', status});
  mkdirSync('.local', {recursive:true});
  writeFileSync('.local/lab-status.json', JSON.stringify(status));
};
const statusTimer = setInterval(report, 2000); statusTimer.unref();
for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => finish('signal').finally(() => process.exit(0)));
let wakeLoop = () => {};
process.on('message', message => {
  if (message === 'stop') finish('stop-request').finally(() => process.exit(0));
  // «Usar esta computadora»: drop the pause after yielding and try right away.
  if (message === 'wake') { runtime.wake(); wakeLoop(); }
});
process.on('disconnect', () => finish('supervisor-gone').finally(() => process.exit(0)));
// Start SSH discovery only after lifecycle hooks exist; SDK cleanup must retain them.
peerSync?.start();
try {
  report();
  let lastTick=Date.now();
  while (!runtime.stopping) {
    // A gap far longer than one turn of this loop means the computer slept: look for the TV again now.
    if(Date.now()-lastTick>60000)tvFinder.reset();
    lastTick=Date.now();
    if(lanAddress()!==startedAddress){await finish('network-changed');process.exit(1);}
    if (process.env.LUMA_OFFLINE_TEST === '1') runtime.setState('waiting','Prueba local sin TV ni Internet.');
    else if (!tvAddress().configured||tvAddress().needsUpdate) {
      try{recovery.restore();}catch(error){diagnostics.event('profile','recovery-error',{error},'error');}
      runtime.lastError = tvAddress().needsUpdate?'La IP guardada no coincide con el perfil SSH; actualízala en Configurar.':`Falta vincular el perfil webOS ${config().device} en esta computadora.`;
      runtime.setState('setup', runtime.lastError);
      if(tvAddress().needsUpdate)tvFinder.maybe('setup')?.then(tvMoved);
    } else {
      try{recovery.capture();}catch(error){diagnostics.event('profile','recovery-error',{error},'error');}
      await runtime.step();
      checkReturnPath();
      tvFinder.maybe(runtime.state)?.then(tvMoved);
      if(runtime.state==='connected')tvFinder.learn().catch(()=>{});
    }
    if(runtime.state==='connected'||runtime.state==='waiting')await profiles.flush();
    report();
    await Promise.race([delay(['offline','standby','setup'].includes(runtime.state) ? 5000 : 1500, undefined, {signal:abort.signal}).catch(() => {}),
      new Promise(resolve => { wakeLoop = resolve; })]);
  }
} finally { await finish('loop-ended'); }
