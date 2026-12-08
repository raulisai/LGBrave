import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {ROOT} from './desktop-config.mjs';
if(process.platform!=='win32'){
 console.log('Lanzador nativo: prueba de carpetas reales reservada a Windows.');
}else{
 const output=execFileSync(process.execPath,[join(ROOT,'scripts/install-windows-app.mjs'),'--build-only'],{cwd:ROOT,windowsHide:true,encoding:'utf8',timeout:60000});
 const receipt=JSON.parse(output.trim());
 const self=JSON.parse(readFileSync(join(ROOT,'.local/windows-native/self-test.json'),'utf8'));
 assert.equal(receipt.selfTest,true);assert.equal(receipt.installed,false,'La prueba no debe reinstalar el panel');
 assert.equal(self.environmentVerified,true);
 assert.match(self.environmentHash,/^[A-F0-9]{64}$/);
 // 22/11: the service died with the Store app that had started it and the icon left it off for 19 h.
 const tray=readFileSync(join(ROOT,'windows/HolyLuma.cs'),'utf8');
 assert.match(tray,/state=="stopped"&&!userStopped/,'el icono vuelve a encender un servicio que se cayó');
 assert.match(tray,/if\(action=="stop"\)userStopped=true;else if\(action=="start"\|\|action=="restart"/,'pero respeta «Apagar»');
 // Like the Mac menu's «Webs…»: the sites page, opened locally so adding or removing is allowed.
 assert.match(tray,/menu\.Items\.Add\("Webs de Holy \(estado, agregar o quitar\)",null,\(s,e\)=>OpenSites\(\)\)/,'el menú de Windows abre las webs de Holy');
 assert.match(tray,/"http:\/\/127\.0\.0\.1:"\+port\+"\/holy-sites\/"/,'en 127.0.0.1, donde el servicio acepta cambios');
 console.log('Lanzador Windows real: compilación y Node hijo conservan carpetas bajo entorno normal y contaminado; sin instalar ni navegar TV.');
}
