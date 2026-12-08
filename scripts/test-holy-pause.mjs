import assert from 'node:assert/strict';import {mkdtempSync,rmSync}from'node:fs';import{join}from'node:path';import{tmpdir}from'node:os';import{HolyBridge}from'./holy/holy-bridge.mjs';import{Library}from'./holy/library.mjs';import{holyAutoplay}from'./holy/page-scripts.mjs';import vm from'node:vm';import{playbackDescriptor,validDescriptor}from'./holy/handoff.mjs';
const dir=mkdtempSync(join(tmpdir(),'holy-pause-')),realNow=Date.now;let clock=100000;Date.now=()=>clock;const bridges=[];
const make=async()=>{let videos=[{t:100,d:3000,paused:false,ready:4,network:2,mediaError:0,area:1920*1080,ended:false}];const calls=[];const cdp={async call(method,params={}){calls.push({method,params});if(method==='Page.getFrameTree')return{frameTree:{frame:{id:'main',url:'https://source.example/'}}};if(method==='Page.addScriptToEvaluateOnNewDocument')return{identifier:String(calls.length)};if(method==='Runtime.evaluate')return{result:{value:params.expression.includes('holySeek')?true:{url:'https://player.example/',top:true,videos,action:''}}};return{};},async evaluate(){return'https://source.example/';},onEvent(){return()=>{};}};const library=new Library(join(dir,bridges.length+'.json'));const catalog={version:1,find:()=>null,pageFallback:()=>false,resolve:async()=>({url:'https://player.example/one',alternatives:['https://player.example/two']}),forgetPlayer(){}};const bridge=await new HolyBridge(cdp,{catalog,library,preferencesFile:join(dir,bridges.length+'-prefs.json'),recorder:false,midStall:25000,stallTimeout:20000,pauseDelay:1000}).start();bridges.push(bridge);clearInterval(bridge.watchTimer);clearInterval(bridge.heartbeatTimer);bridge.contexts.set(5,{id:5,auxData:{isDefault:true,frameId:'main'}});await bridge.play({source:'test',kind:'movie',title:'Paused movie',url:'https://source.example/movie'});bridge.frames.set(bridge.mainFrame,'https://player.example/one');bridge.navigation.phase='complete';await bridge.watch();return{bridge,calls,set:v=>{videos=v;},video:()=>videos[0],navigations:()=>calls.filter(c=>c.method==='Page.navigate').length};};
try{
 // A media error after a long pause must not be interpreted as an active stall.
 const a=await make();let v={...a.video(),t:1500};a.set([v]);await a.bridge.watch();const count=a.navigations();v={...v,paused:true,mediaError:3};a.set([v]);clock+=20*60000;await a.bridge.watch();assert.equal(a.navigations(),count,'A paused video with a media error must keep its server');assert.equal(a.bridge.session.rescues||0,0);
 // Lost samples and a navigation error while paused must retain the session too.
 a.set([]);a.bridge.navigation.phase='error';clock+=60000;await a.bridge.watch();assert.ok(a.bridge.session,'A pause must survive transient inspection/navigation errors');assert.equal(a.navigations(),count);
 // A resume starts fresh stall clocks. Actual unpaused stalls still recover.
 a.bridge.navigation.phase='complete';a.set([{...v,paused:false,mediaError:0}]);await a.bridge.watch();assert.equal(a.navigations(),count,'Resuming after a long pause must not immediately fail over');clock+=26000;await a.bridge.watch();assert.equal(a.navigations(),count+1,'An actual unpaused stall must still recover');
 // The opening-seconds clock must also forget paused time.
 const b=await make();b.set([{...b.video(),t:5}]);await b.bridge.watch();b.set([{...b.video(),paused:true}]);clock+=60000;await b.bridge.watch();const beforeResume=b.navigations();b.set([{...b.video(),paused:false}]);await b.bridge.watch();assert.equal(b.navigations(),beforeResume,'A pause in the first seconds cannot consume the startup stall deadline');
 // Paused near the end is not an ended episode and cannot start a countdown.
 const c=await make();let ends=0;c.bridge.showEndCard=async()=>{ends++;};c.set([{...c.video(),t:2998,paused:true}]);clock+=60000;await c.bridge.watch();assert.equal(ends,0,'A paused last-second frame is not an automatic next episode');
 let autoNext=0;c.bridge.session.card={kind:'end',timer:setTimeout(()=>autoNext++,0)};await c.bridge.watch();await new Promise(r=>setTimeout(r,5));assert.equal(autoNext,0,'An existing end countdown must be cancelled by a pause');assert.notEqual(c.bridge.session.card?.kind,'end');
 // Another frame's playing video cannot replace the paused main feature.
 c.set([{t:1600,d:3000,paused:true,ready:4,mediaError:0,area:1920*1080,ended:false},{t:5,d:120,paused:false,ready:4,area:320*180,ended:false}]);await c.bridge.watch();assert.equal(c.bridge.session.position.d,3000);assert.equal(c.bridge.session.position.t,1600);
 // Automatic recovery entry points must honor the hold even before a fresh sample arrives.
 const before=c.navigations();await c.bridge.rescue(c.bridge.session,1600);await c.bridge.serverFailed(c.bridge.session);assert.equal(c.navigations(),before);
 // A trusted player pause must defeat autoplay, including in a new isolated world.
 const events={};let plays=0;const video={dataset:{},paused:false,currentTime:100,duration:3000,readyState:4,networkState:2,clientWidth:1920,clientHeight:1080,ended:false,buffered:{length:0},addEventListener:(name,fn)=>events[name]=fn,play(){plays++;return Promise.resolve();}};
 const win={};win.top=win;const ctx=vm.createContext({window:win,document:{querySelectorAll:selector=>selector==='video'?[video]:[],querySelector:()=>null},location:{href:'https://player.example/',hostname:'player.example'},getComputedStyle:()=>({visibility:'visible'}),options:{passive:true}});
 vm.runInContext('('+holyAutoplay.toString()+')(options)',ctx);video.paused=true;events.pause();ctx.options={passive:false};const held=vm.runInContext('('+holyAutoplay.toString()+')(options)',ctx);assert.equal(held.videos[0].userPaused,true);assert.equal(plays,0);delete win.__holyAuto;vm.runInContext('('+holyAutoplay.toString()+')(options)',ctx);assert.equal(plays,0,'A reconnect cannot autoplay an explicit pause');events.play();assert.equal(video.dataset.holyUserPaused,undefined);
 // Startup play/pause at zero is a provider loading cycle, never a user pause.
 video.currentTime=0;video.paused=true;video.dataset={holySeenPlaying:'1',holyUserPaused:'1'};plays=0;ctx.options={passive:false};vm.runInContext('('+holyAutoplay.toString()+')(options)',ctx);assert.equal(plays,1,'Stale zero-time pause cannot block startup');assert.equal(video.dataset.holyUserPaused,undefined);events.play();events.pause();assert.equal(video.dataset.holyUserPaused,undefined,'A play/pause loading cycle at zero is not user intent');
 const startup=await make();startup.bridge.session.phase='opening';startup.bridge.session.position=null;startup.set([{t:0,d:3000,paused:true,userPaused:true,ready:4,area:1920*1080,ended:false}]);await startup.bridge.watch();assert.equal(startup.bridge.session.userPaused,false,'An opening zero-time marker cannot freeze the loading curtain');startup.set([{t:1,d:3000,paused:false,userPaused:false,ready:4,area:1920*1080,ended:false}]);await startup.bridge.watch();assert.equal(startup.bridge.session.phase,'playing');
 const descriptor=playbackDescriptor({item:{source:'doramasflix',kind:'dorama',title:'Paused show',url:'https://doramasflix.io/capitulos/paused-1x4',show:'https://doramasflix.io/doramas/paused',episode:4},position:{t:1600,d:3000},userPaused:true},'old-computer');assert.equal(validDescriptor(descriptor).paused,true);await c.bridge.endSession();c.bridge.cdp.evaluate=async()=>descriptor;assert.equal(await c.bridge.adoptPlayback(),true);assert.equal(c.bridge.session.userPaused,true,'A computer handoff must retain the pause');const heldHandoff=c.navigations();await c.bridge.rescue(c.bridge.session,1600);assert.equal(c.navigations(),heldHandoff);
 await c.bridge.endSession();c.bridge.cdp.evaluate=async()=>({...descriptor,position:null,paused:true});assert.equal(await c.bridge.adoptPlayback(),true);assert.equal(c.bridge.session.phase,'opening','Reconnect to an unstarted player must keep startup automation');assert.equal(c.bridge.session.userPaused,false,'Stale pause at zero must not survive adoption');
 // Films with zero/one language used to skip the panel entirely.
 for(const versions of [[],[{id:'es',label:'Español',kind:'dub'}]]){
   const f=await make();f.bridge.session.versions=versions;f.bridge.session.version='es';
   const rendered=[];f.bridge.curtain=async s=>{rendered.push(s);};
   f.set([{...f.video(),paused:true}]);await f.bridge.watch();clock+=1500;await f.bridge.watch();
   const s=f.bridge.session;assert.equal(s.card?.kind,'pause');
   assert.ok(rendered.some(r=>r.includes('Seguir viendo')));
   assert.ok(!s.card.options.some(o=>o.action==='episodes'||o.action==='versions'));
   assert.ok(!s.card.options.some(o=>o.action==='server-next'),'one server selector only');assert.ok(s.card.options.some(o=>o.action==='servers'));
   f.set([{...f.video(),paused:false}]);await f.bridge.watch();assert.equal(s.card,null,'resume removes film panel');
   s.versions=[{id:'es',label:'Español',kind:'dub'},{id:'en',label:'Original',kind:'orig'}];
   await f.bridge.showPauseCard(s);assert.ok(s.card.options.some(o=>o.action==='versions'));
   s.item={...s.item,kind:'series',show:'https://source.example/show',episode:2};
   await f.bridge.showPauseCard(s);assert.ok(s.card.options.some(o=>o.action==='episodes'));
   s.position={t:750,d:3000};const before=f.navigations();
   await f.bridge.chooseCard(s,s.card.options.findIndex(o=>o.action==='servers'));assert.equal(s.card.kind,'servers');
   await f.bridge.chooseCard(s,s.card.options.findIndex(o=>o.url==='https://player.example/two'));
   assert.equal(s.resumeAt,750);assert.equal(s.forceResume,750);assert.equal(f.navigations(),before+1);
   assert.equal(s.target,'https://player.example/two');assert.equal(s.version,'es');
   s.serverChoices=[s.target];await f.bridge.showPauseCard(s);assert.ok(!s.card.options.some(o=>o.action==='servers'));
 }
 // After handoff, source metadata loads behind an already visible panel.
 for(const stale of [false,true]){
   const f=await make(),s=f.bridge.session;let finish,asked;
   s.adopted=true;s.versionKind='dub';s.queue=[];s.serverChoices=[];f.bridge.curtain=async()=>{};
   f.bridge.catalog.resolve=(_item,choice)=>{asked=choice;return new Promise(r=>{finish=r;});};
   await f.bridge.showPauseCard(s);assert.equal(s.card.kind,'pause');assert.equal(asked.kind,'dub');
   const card=s.card;if(stale)s.target='https://player.example/changed';
   finish({url:'https://player.example/one',alternatives:['https://player.example/two'],version:'es',versions:[{id:'es',kind:'dub'},{id:'en',kind:'orig'}]});
   await new Promise(r=>setImmediate(r));
   if(stale){assert.equal(s.card,card);assert.equal(s.queue.length,0,'stale metadata cannot replace a different player');}
   else{assert.ok(s.card.options.some(o=>o.action==='versions'));assert.ok(s.card.options.some(o=>o.action==='servers'));assert.ok(s.serverChoices.includes(s.target),'the one playing is in the list');}
 }
 console.log('Pausa larga y menú: películas sin idiomas/idioma único, series, idiomas, servidor con progreso, metadatos tras relevo, reanudación y recuperación correctos (sin TV).');
}finally{Date.now=realNow;for(const b of bridges)await b.stop();rmSync(dir,{recursive:true,force:true});}
