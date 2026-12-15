// Full compiled UI in an isolated Chrome profile. No TV, microphone or user data.
// Run after build:holy and build:holy-web; CHROME may select Chrome/Edge/Brave.
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join,resolve,extname} from 'node:path';
import {tmpdir} from 'node:os';
import {connectTV,waitFor} from './cdp.mjs';

const chrome=[process.env.CHROME,'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&existsSync(p));
assert.ok(chrome,'Set CHROME to a Chromium browser executable');
const scratch=mkdtempSync(join(tmpdir(),'holy-voice-browser-'));
const requests=[],errors=[];
const movie={source:'fixture',title:'Rain Man',kind:'movie',url:'https://fixture.example/rain-man',genres:[]};
const home={rows:[{id:'movies',title:'Películas',items:[movie]}],items:[movie],sources:[],updatedAt:1,catalogVersion:1,libraryVersion:1};
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://fixture');
 if(url.pathname.startsWith('/holy-api/')){
  res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');
  if(url.pathname==='/holy-api/search'){requests.push({q:url.searchParams.get('q'),source:url.searchParams.get('source')});res.end(JSON.stringify({items:[movie]}));}
  else res.end(JSON.stringify(url.pathname==='/holy-api/home'?home:{ok:true}));
  return;
 }
 const tv=url.pathname.startsWith('/holy/');
 const relative=(tv?url.pathname.slice(6):url.pathname.slice(1))||'index.html';
 const root=resolve(tv?'dist-holy':'dist-holy-web'),file=resolve(root,relative);
 if(!file.startsWith(root+'/')&&!file.startsWith(root+'\\')){res.writeHead(403).end();return;}
 try{res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html'})[extname(file)]||'application/octet-stream');res.end(readFileSync(file));}catch{res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base=`http://holy.test:${server.address().port}`;
const child=spawn(chrome,['--headless=new','--no-first-run','--no-default-browser-check','--no-proxy-server','--host-resolver-rules=MAP holy.test 127.0.0.1',`--user-data-dir=${join(scratch,'profile')}`,'--remote-debugging-port=0','about:blank'],{stdio:'ignore',windowsHide:true});
let cdp;
try{
 child.on('error',e=>errors.push(e.message));
 const portFile=join(scratch,'profile','DevToolsActivePort');
 await waitFor(()=>existsSync(portFile)&&readFileSync(portFile,'utf8').includes('\n'),15000);
 const port=readFileSync(portFile,'utf8').split('\n')[0];
 cdp=await connectTV(`http://127.0.0.1:${port}`,'',{select:targets=>targets.find(t=>t.type==='page')});
 await cdp.call('Page.enable');await cdp.call('Runtime.enable');
 cdp.onEvent(e=>{if(e.method==='Runtime.exceptionThrown')errors.push(e.params.exceptionDetails.text);});
 const injection=await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:`window.PalmSystem={};window.__voiceCreated=0;window.__aborts=0;window.SpeechRecognition=window.webkitSpeechRecognition=class{constructor(){window.__voiceCreated++;window.__heard=this;}start(){}abort(){window.__aborts++;}};`});
 await cdp.call('Page.navigate',{url:base+'/holy/'});
 await waitFor(()=>cdp.evaluate('window.__lumaReady===true'),10000);
 const blue=()=>cdp.call('Input.dispatchKeyEvent',{type:'keyDown',key:'ColorF3Blue',windowsVirtualKeyCode:406,nativeVirtualKeyCode:406});
 await blue();
 await waitFor(()=>cdp.evaluate("!!document.querySelector('.listening')"),5000);
 assert.equal(await cdp.evaluate('window.__voiceCreated'),1);
 assert.equal(await cdp.evaluate("document.activeElement?.matches('.searchbar input')"),false,'blue must not require native keyboard');
 await cdp.evaluate(`window.__heard.onresult({results:[Object.assign([{transcript:'Rain'}],{isFinal:false})]})`);
 assert.equal(requests.some(r=>r.q==='Rain'),false,'interim fragment cannot search');
 await cdp.evaluate(`window.__heard.onresult({results:[Object.assign([{transcript:'Rain'}],{isFinal:true}),Object.assign([{transcript:'Man'}],{isFinal:true})]})`);
 await waitFor(()=>requests.some(r=>r.q==='Rain Man'),6000);
 await waitFor(()=>cdp.evaluate("document.querySelector('.row')?.textContent.includes('Rain Man')"),5000);
 assert.equal(await cdp.evaluate('window.__aborts'),1,'recognition result releases audio');
 await blue();await waitFor(()=>cdp.evaluate('window.__voiceCreated===2'),5000);await blue();
 await waitFor(()=>cdp.evaluate("!document.querySelector('.listening')"),5000);
 await cdp.call('Page.navigate',{url:base+'/holy/?fresh=1#search=voice'});
 await waitFor(()=>cdp.evaluate("window.__lumaReady===true&&!!document.querySelector('.listening')&&location.hash===''"),10000);
 assert.equal(await cdp.evaluate('window.__voiceCreated'),1,'fresh return route starts direct voice');
 await blue();
 await cdp.evaluate('window.SpeechRecognition=window.webkitSpeechRecognition=undefined');await blue();
 await waitFor(()=>cdp.evaluate("document.activeElement?.matches('.searchbar input')"),5000);
 await cdp.evaluate(`const input=document.querySelector('.searchbar input');input.value='Rain Man teclado';input.dispatchEvent(new Event('change',{bubbles:true}));`);
 await waitFor(()=>requests.some(r=>r.q==='Rain Man teclado'),6000);
 await cdp.call('Page.removeScriptToEvaluateOnNewDocument',{identifier:injection.identifier});
 await cdp.call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:`window.__voiceCreated=0;window.SpeechRecognition=window.webkitSpeechRecognition=class{constructor(){window.__voiceCreated++;}start(){throw Error('must not capture on insecure LAN');}abort(){}};`});
 await cdp.call('Page.navigate',{url:base+'/'});
 await waitFor(()=>cdp.evaluate("!!document.querySelector('[aria-label=Buscar]')"),10000);
 await cdp.evaluate(`document.querySelector('[aria-label=Buscar]').click()`);
 await waitFor(()=>cdp.evaluate("!!document.querySelector('.searchbar .mic')"),5000);
 await cdp.evaluate(`document.querySelector('.searchbar .mic').click()`);
 assert.equal(await cdp.evaluate('window.isSecureContext'),false,'tests LAN HTTP, not trusted localhost');
 assert.equal(await cdp.evaluate('window.__voiceCreated'),0);
 assert.equal(await cdp.evaluate("document.activeElement?.matches('.searchbar input')"),true);
 await cdp.evaluate(`const input=document.querySelector('.searchbar input');input.value='Rain Man móvil';input.dispatchEvent(new Event('change',{bubbles:true}));`);
 await waitFor(()=>requests.some(r=>r.q==='Rain Man móvil'),6000);
 assert.deepEqual(errors,[]);
 console.log('UI compilada: azul406→micrófono sin teclado, resultado→búsqueda/abort, cancelación, retorno #search=voice y alternativa móvil HTTP correctos. Chrome aislado, reconocimiento simulado, sin TV.');
}finally{
 cdp?.close();child.kill();server.closeAllConnections();await new Promise(r=>server.close(r));
 await new Promise(r=>setTimeout(r,500));
 rmSync(scratch,{recursive:true,force:true,maxRetries:10,retryDelay:200});
}
