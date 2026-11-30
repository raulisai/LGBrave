import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,rmSync,utimesSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {adoptPackagedSettings,currentPackage,packagedAncestor,launchThroughShell,packageCaches,packagedCopies} from '../desktop/shared/app-package.mjs';
import {createProfileRecovery} from '../desktop/shared/profile-recovery.mjs';
import {createSleepClock} from '../desktop/shared/repair-monitor.mjs';
import {repairPlan} from '../desktop/shared/repair-policy.mjs';
import {createDesktopRepair} from '../desktop/shared/desktop-repair.mjs';
import {RepairJournal} from '../desktop/shared/repair-journal.mjs';
const dir=mkdtempSync(join(tmpdir(),'holy-package-'));let passed=0;
const check=async(name,fn)=>{await fn();passed++;};
const put=(file,text)=>{mkdirSync(dirname(file),{recursive:true});writeFileSync(file,text);};
try{
 const local=join(dir,'Local'),cache=name=>join(local,'Packages',name,'LocalCache');
 const relative=join('.webos','tv','novacom-devices.json'),store='Vendor.App_abc';
 mkdirSync(cache(store),{recursive:true});mkdirSync(join(local,'Packages','NoCache_abc'),{recursive:true});
 const lab={name:'lg-lab',host:'192.168.1.134',port:'9922',username:'prisoner',type:'starfish',files:'stream',privateKey:{openSsh:'tv-key'},passphrase:'FIXTURE_PASS'};
 await check('Only packages that keep private data are listed; other systems list none',()=>{
  assert.deepEqual(packageCaches(local).map(item=>item.name),[store]);assert.deepEqual(packageCaches(''),[]);assert.deepEqual(packageCaches(join(dir,'missing')),[]);
 });
 await check('Private copies come newest first',()=>{
  put(join(cache('Old.App_abc'),'Local','state.json'),'{}');put(join(cache(store),'Local','state.json'),'{}');
  utimesSync(join(cache('Old.App_abc'),'Local','state.json'),new Date(1000),new Date(1000));
  assert.deepEqual(packagedCopies('Local','state.json',local).map(item=>item.name),[store,'Old.App_abc']);
  rmSync(join(cache('Old.App_abc')),{recursive:true});
 });
 await check('A redirected write names the app; a normal one does not, and no probe stays',()=>{
  const none=()=>'';
  assert.equal(currentPackage({local,ancestry:none}),'');
  assert.equal(currentPackage({local,ancestry:none,write:(file,text)=>put(join(cache(store),'Local','HolyLuma',file.split(/[\\/]/).pop()),text)}),store);
  assert.deepEqual(readdirSync(join(local,'HolyLuma')),[]);
  assert.equal(currentPackage({local:'',ancestry:none}),'');
 });
 await check('A Store app that no longer redirects AppData is still found among the parent processes',()=>{
  const tree=[{ProcessId:10,ParentProcessId:9,ExecutablePath:'C:\\Program Files\\nodejs\\node.exe'},
   {ProcessId:9,ParentProcessId:8,ExecutablePath:'C:\\Users\\x\\AppData\\Local\\Claude-Data\\claude_pzs8sxrjxfjjc\\claude-code\\claude.exe'},
   {ProcessId:8,ParentProcessId:7,ExecutablePath:'C:\\Program Files\\WindowsApps\\Claude_6.28899.6.0_x64__pzs8sxrjxfjjc\\app\\claude.exe'},
   {ProcessId:7,ParentProcessId:1,ExecutablePath:'C:\\WINDOWS\\system32\\sihost.exe'}];
  assert.equal(packagedAncestor({pid:10,processes:()=>tree}),'Claude_pzs8sxrjxfjjc');
  assert.equal(currentPackage({local:'',ancestry:()=>packagedAncestor({pid:10,processes:()=>tree})}),'Claude_pzs8sxrjxfjjc');
  const shell=[{ProcessId:5,ParentProcessId:4,ExecutablePath:'C:\\Program Files\\nodejs\\node.exe'},{ProcessId:4,ParentProcessId:3,ExecutablePath:'C:\\Users\\x\\AppData\\Local\\Programs\\HolyLuma\\HolyLuma.exe'},{ProcessId:3,ParentProcessId:3,ExecutablePath:'C:\\Windows\\explorer.exe'}];
  assert.equal(packagedAncestor({pid:5,processes:()=>shell}),'','started by the shortcut: outside any app');
  assert.equal(packagedAncestor({pid:5,processes:()=>[]}),'');
  assert.equal(currentPackage({local:'',ancestry:()=>{throw Error('x');}}),'');
 });
 await check('Doctor del panel saca de la app un servicio que se cerraría con ella; el vigilante y una sesión activa no',async()=>{
  const report={state:'waiting',running:true,appPackage:'Claude_pzs8sxrjxfjjc',tv:{configured:true,needsUpdate:false},tvReachable:true};
  assert.equal(repairPlan(report,{canRelaunch:true}).code,'service-in-app');
  assert.match(repairPlan(report,{canRelaunch:true}).message,/dentro de Claude/);
  assert.equal(repairPlan(report,{}).code,'app-not-open','el vigilante no puede salir de la app: no reinicia en bucle');
  let restarts=0,state={...report};
  const fake={restore:()=>({restored:false}),capture(){},inspect:()=>({profilePresent:true,keyPresent:true,registry:'ok'})};
  const repair=createDesktopRepair({status:async()=>state,recovery:fake,start:async()=>{},restart:async()=>{restarts++;state={...report,appPackage:''};},relaunch:true,journal:new RepairJournal(),verifyAttempts:1});
  const result=await repair();
  assert.equal(restarts,1);assert.equal(result.diagnosis.code,'service-in-app');assert.equal(result.repair.outcome,'waiting');
  state={...report,state:'connected'};await repair();assert.equal(restarts,1,'conectado: no se corta lo que se está viendo');
 });
 const home=join(dir,'owner'),registry=join(dir,'real','devices.json'),backup=join(dir,'backup.json');
 const load=()=>{try{return JSON.parse(readFileSync(registry,'utf8'));}catch{return null;}};
 const recovery=createProfileRecovery({registry:()=>({file:registry,devices:load()}),device:()=> 'lg-lab',home:()=>home,cache:backup,packaged:()=>packagedCopies('Roaming',relative,local)});
 put(join(home,'.ssh','tv-key'),'-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nFAKE TEST KEY');
 await check('An encrypted key cannot be rebuilt from the public backup',()=>{
  put(registry,JSON.stringify([{...lab,name:'lg-lab'}]));assert.equal(recovery.capture(),true);
  assert.ok(!readFileSync(backup,'utf8').includes('FIXTURE_PASS'));
  put(registry,JSON.stringify([{name:'emulator'}]));
  assert.equal(recovery.inspect().backupUsable,false);assert.equal(recovery.restore().reason,'authorization-required');
 });
 await check('The profile another app kept private moves whole, beside the other devices',()=>{
  put(join(cache(store),'Roaming',relative),JSON.stringify([{name:'emulator'},lab]));
  assert.equal(recovery.inspect().packagedProfile,true);
  assert.equal(recovery.restore().restored,true);
  assert.deepEqual(load().map(item=>item.name),['emulator','lg-lab']);
  assert.equal(load()[1].passphrase,'FIXTURE_PASS');assert.equal(load()[1].files,'stream');
  assert.ok(!readFileSync(backup,'utf8').includes('FIXTURE_PASS'),'La copia pública sigue sin secretos');
  assert.equal(recovery.restore().reason,'present');
 });
 await check('A private profile whose key is gone asks for authorization again',()=>{
  rmSync(join(home,'.ssh','tv-key'));put(registry,'[]');
  assert.equal(recovery.inspect().packagedProfile,false);assert.equal(recovery.restore().reason,'authorization-required');
 });
 await check('Sync settings are adopted only when ours have no usable key',()=>{
  const target=join(local,'HolyLuma','peer-sync.json'),file=join('HolyLuma','peer-sync.json'),usable=saved=>/^[a-f0-9]{64}$/.test(saved?.key||'');
  const paired={id:'a'.repeat(36),key:'b'.repeat(64),peers:[{host:'192.168.1.148'}]};
  put(join(cache(store),'Local',file),JSON.stringify(paired));put(target,JSON.stringify({id:'c'.repeat(36),key:'',peers:[]}));
  assert.equal(adoptPackagedSettings(target,file,usable,local),store);assert.deepEqual(JSON.parse(readFileSync(target,'utf8')),paired);
  put(join(cache(store),'Local',file),JSON.stringify({...paired,key:'d'.repeat(64)}));
  assert.equal(adoptPackagedSettings(target,file,usable,local),'');assert.equal(JSON.parse(readFileSync(target,'utf8')).key,paired.key);
 });
 await check('The shell receives the installed shortcut; without it the caller keeps its route',async()=>{
  const appData=join(dir,'Roaming'),launched=[];
  const launch=(binary,args)=>{launched.push([binary,args]);const child=new EventEmitter();child.unref=()=>{};queueMicrotask(()=>child.emit('spawn'));return child;};
  assert.equal(await launchThroughShell({appData,windows:'W',launch}),false);assert.equal(launched.length,0);
  const link=join(appData,'Microsoft','Windows','Start Menu','Programs','Holy y Luma.lnk');put(link,'');
  assert.equal(await launchThroughShell({appData,windows:'W',launch}),true);assert.deepEqual(launched,[[join('W','explorer.exe'),[link]]]);
  assert.equal(await launchThroughShell({appData,windows:'W',launch:()=>{const child=new EventEmitter();queueMicrotask(()=>child.emit('error',Error('blocked')));return child;}}),false);
 });
 await check('Waking from sleep is told apart from a stuck worker',()=>{
  let time=0;const resumed=createSleepClock({now:()=>time});
  time=1000;assert.equal(resumed(),0);time=2000;assert.equal(resumed(),0);
  time=3600000;assert.equal(resumed(),3598000);time=3601000;assert.equal(resumed(),0);
 });
 assert.equal(existsSync(join(local,'HolyLuma','peer-sync.json.tmp')),false);
 console.log(passed+' comprobaciones de apps de Tienda: datos privados, perfil cifrado, ajustes y arranque fuera de la app.');
}finally{rmSync(dir,{recursive:true,force:true});}
