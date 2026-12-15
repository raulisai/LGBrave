import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {parse,compileModule} from 'svelte/compiler';
const source=readFileSync(new URL('../src/Holy.svelte',import.meta.url),'utf8');
const body=parse(source,{modern:true}).instance.content.body;
const pick=name=>{const node=body.find(n=>n.id?.name===name||n.declarations?.some(d=>d.id.name===name));assert.ok(node,name);return source.slice(node.start,node.end);};
const code=[
 `import {voicePhrase} from ${JSON.stringify(new URL('../src/voice.js',import.meta.url).href)};`,
 `let section='inicio',episodesView=null,category=null,rowIndex=0,navIndex=0,inNav=true,inSearch=false,sheet=null,langSheet=null,opening=null,notice='',query='',searchTimer;
 const location={hash:'',pathname:'/holy/',search:''};const history={replaceState(){location.hash=''}};const openEpisodes=()=>{};
 const SECTIONS=[{id:'buscar'}];let focuses=0,blurred=0,created=0,aborts=0,latest;
 const document={activeElement:null};const searchInput={focus(){focuses++},blur(){blurred++;document.activeElement=null;}};const tick=async()=>{};const apiBase='http://fixture';const reportFailure=()=>{};
 const window={};const navigator={userAgent:''};const calls=[];const timers=new Map();let serial=0;
 const setTimeout=(fn,ms)=>{timers.set(++serial,{fn,ms});return serial;};const clearTimeout=id=>timers.delete(id);
 const search=()=>calls.push(query);
 let startError=false,endOnAbort=true;class Speech{constructor(){created++;latest=this;}start(){if(startError)throw Error('audio busy');}abort(){aborts++;if(endOnAbort)this.onend?.();}}
 `,
 ...['listening','voiceText','recognizer','voiceWatchdog','voiceFinishTimer','voiceStartTimer','voiceTurn','voiceReadyAt','voiceAttempts','focusSearch','stopListening','voiceSearch','beginVoice','leaveSearch','typed','episodesFromAddress'].map(pick),
 `export async function setup(ua,available=true,palm=false,webOS=false){stopListening();voiceReadyAt=0;document.activeElement=null;navigator.userAgent=ua;window.PalmSystem=palm?{}:undefined;window.webOSSystem=webOS?{}:undefined;window.webkitSpeechRecognition=available?Speech:undefined;created=focuses=blurred=aborts=0;startError=false;endOnAbort=true;notice=query='';section='inicio';calls.length=0;timers.clear();}
 export async function start(){voiceSearch();await tick();return state();}
 export function state(){return{section,query,notice,created,focuses,blurred,aborts,listening,voiceText,calls:[...calls],timers:[...timers.values()].map(t=>t.ms)};}
 export function failStart(){startError=true;}
 export function holdEnd(){endOnAbort=false;}
 export function handlers(){return{result:latest.onresult,error:latest.onerror,speechStart:latest.onspeechstart,speechEnd:latest.onspeechend};}
 export function keyboard(){document.activeElement=searchInput;}
 export function error(value){latest.onerror?.({error:value});return state();}
 export function result(text){latest.onresult?.({results:[Object.assign([{transcript:text}],{isFinal:true})]});return state();}
 export function segments(...entries){latest.onresult?.({results:entries.map(([text,final])=>Object.assign([{transcript:text}],{isFinal:final}))});return state();}
 export function end(){latest.onend?.();return state();}
 export function speechStart(){latest.onspeechstart?.();}
 export function stop(){stopListening();return state();}
 export function leave(){leaveSearch('up');return state();}
 export function input(text){typed({currentTarget:{value:text}});return state();}
 export function fire(ms){for(const [id,t]of [...timers])if(t.ms<=ms){timers.delete(id);t.fn();}return state();}
 export async function route(){location.hash='#search=voice';episodesFromAddress();await tick();return state();}
 `].join('\n');
const output=compileModule(code,{filename:'voice.svelte.js',generate:'client',dev:false}).js.code.replace(/from ['"]svelte\/internal\/client['"]/g,'from '+JSON.stringify(import.meta.resolve('svelte/internal/client')));
const dir=mkdtempSync(join(tmpdir(),'holy-voice-'));
try{
 const file=join(dir,'voice.mjs');writeFileSync(file,output);const ui=await import(pathToFileURL(file).href);
 for(const ua of ['Mozilla/5.0 (Web0S; Linux/SmartTV)','webOS.TV-2025','NetCast.TV']){
  await ui.setup(ua);const s=await ui.start();assert.equal(s.created,1,'LG retains one-press microphone');assert.equal(s.focuses,0,'blue must not open keyboard');assert.equal(s.listening,true);
 }
 await ui.setup('Chromium',true,true,true);assert.equal((await ui.start()).created,1,'native platform objects must not force extra keyboard steps');
 const input=ui.input('One Pace');assert.equal(input.query,'One Pace');assert.deepEqual(ui.fire(700).calls,['One Pace'],'native change-only dictation must submit the new value');
 ui.input('One');ui.input('One Piece');assert.deepEqual(ui.fire(700).calls,['One Pace','One Piece'],'debounce keeps the final dictated title');
 await ui.setup('Chromium');assert.equal((await ui.start()).listening,true);ui.result('  Mr. Robot  ');const result=ui.fire(1600);assert.deepEqual(result.calls,['Mr. Robot']);assert.equal(result.listening,false);assert.equal(result.timers.length,0);
 await ui.setup('Web0S');await ui.start();ui.segments(['El',false]);assert.deepEqual(ui.fire(1600).calls,[],'interim word cannot submit');ui.segments(['El señor',true]);ui.speechStart();assert.deepEqual(ui.fire(1600).calls,[],'speech resuming cancels early finish');ui.segments(['El señor',true],['de los anillos',false]);assert.equal(ui.state().voiceText,'El señor de los anillos');assert.deepEqual(ui.fire(1600).calls,[]);ui.segments(['El señor',true],['de los anillos',true]);assert.deepEqual(ui.end().calls,['El señor de los anillos'],'all final segments, not only results[0]');
 await ui.setup('Web0S');await ui.start();ui.segments(['Rain',false]);ui.segments(['Rain Man',false]);assert.deepEqual(ui.end().calls,[],'unfinished transcription must not search');
 for(const kind of ['not-allowed','service-not-allowed','network','no-speech']){
  await ui.setup('Chromium');await ui.start();const old=ui.handlers();const s=ui.error(kind);assert.equal(s.aborts,1,kind);assert.equal(s.listening,false);assert.deepEqual(s.timers,[]);ui.fire(1800);assert.equal(ui.state().created,1,'no automatic retry can contend for audio');
  await ui.start();assert.equal(ui.state().created,1,'new capture waits for aborted service to release');ui.fire(700);old.result({results:[[{transcript:'Obsoleto'}]]});old.error({error:'aborted'});assert.equal(ui.state().listening,true,'stale callbacks cannot stop a newer request');assert.deepEqual(ui.state().calls,[]);
 }
 for(const kind of ['aborted','audio-capture']){
  await ui.setup('Web0S');await ui.start();ui.error(kind);assert.equal(ui.state().aborts,1);assert.equal(ui.state().listening,true);assert.deepEqual(ui.state().timers,[1800]);ui.fire(1800);assert.equal(ui.state().created,2);ui.error(kind);ui.fire(1800);assert.equal(ui.state().created,3);ui.error(kind);assert.equal(ui.state().listening,false);assert.deepEqual(ui.state().timers,[],'third failure stops, no loop');
  await ui.setup('Web0S');await ui.start();ui.holdEnd();ui.error(kind);ui.fire(1800);assert.equal(ui.state().created,1,'no new audio before prior end');ui.fire(2500);assert.equal(ui.state().listening,false);assert.equal(ui.state().created,1);
  await ui.setup('Web0S');await ui.start();ui.error(kind);await ui.start();ui.fire(1800);assert.equal(ui.state().created,1,'blue cancels queued retry');
 }
 await ui.setup('Chromium');ui.failStart();const failed=await ui.start();assert.equal(failed.aborts,1);assert.deepEqual(failed.timers,[],'start exception cleans request and watchdog');
 await ui.setup('Chromium');await ui.start();ui.leave();assert.equal(ui.state().aborts,1);assert.deepEqual(ui.state().timers,[]);
 await ui.setup('Chromium');await ui.start();assert.equal(ui.fire(12000).aborts,1);
 await ui.setup('Chromium',false);assert.equal((await ui.start()).focuses,1);
 await ui.setup('Web0S');ui.keyboard();await ui.start();assert.equal(ui.state().created,0,'native keyboard must release before starting audio');ui.fire(700);assert.equal(ui.state().created,1);
 await ui.setup('Web0S');const routed=await ui.route();assert.equal(routed.section,'buscar');assert.equal(routed.focuses,0);assert.equal(routed.created,1);
 await ui.start();await ui.start();assert.equal(ui.state().created,1);ui.stop();ui.fire(700);assert.equal(ui.state().created,1,'cancel during audio release delay cannot reopen capture');
 assert.match(source,/onchange=\{typed\}/);assert.match(source,/if \(!event\.repeat\)/);
 console.log('Voz Holy: azul→micrófono directo, sin teclado; abort/end antes de reintentos limitados, cancelación y callbacks obsoletos correctos (Svelte real, sin micrófono).');
}finally{rmSync(dir,{recursive:true,force:true});}
