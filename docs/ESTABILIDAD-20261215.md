# Estabilidad · 15/12/2026: punto de control, cierres de la TV y ligereza

Todo se hizo desde Windows. La TV estaba en el salvapantallas, con Holy en su inicio y sin vídeo.
No se reprodujo nada en la TV.

## 1. Punto de control estable 0.9.36

- `releases/estable-0.9.36/` contiene:
  - Los IPK que tiene la LG: Holy 0.9.36, cuyo JS `index-DrenvXLt.js` tiene el mismo SHA256 que el
    leído en la TV el 15/12, y Luma 0.9.2, con el mismo hash que el 14/12.
  - `SHA256SUMS`.
  - `LEEME.md`, con los pasos para volver.
- Etiqueta git `estable-0.9.36`, subida a GitHub (commit 2b77c9c).
- Antes de crearlo pasaron `npm test` y `npm run playback:check` (58 casos, 10 fuentes, 3 builds).
- Comandos: `npm run stable:verify` comprueba los archivos y `npm run stable:install` reinstala las
  dos apps. Este último hay que correrlo desde una terminal normal.

## 2. Qué dicen los registros (31/10–15/12)

Fuentes: `history-2026-1{1,2}.jsonl`, `connection-*.jsonl`, `diagnostics.jsonl*` y `flight.log`.
Se revisaron 66 cierres de la app con un vídeo abierto (`player-disconnected`). Clasificación:

| Qué pasó | Nov | Dic | Cómo se reconoce |
| --- | --- | --- | --- |
| La TV se apagó | 13 | 6 | La TV sale de la red entre 0 y 66 s después; casi siempre de noche y sin volver en horas |
| La app se cerró con la TV encendida y el usuario volvió | 7 | 6 | Mismo título de nuevo en menos de 15 min |
| La app se cerró con la TV encendida, sin volver pronto | 15 | 2 | — |
| Se cerró mientras se abría el título | 6 | 3 | Fase `opening` |
| Se cerró en los créditos | 4 | 3 | A menos de 60 s del final |
| Se cerró tras un atasco y cambio de servidor | 0 | 1 | Atascado 30 s antes |

- **Pasa con todas las fuentes:** JKAnime 10, YouTube 10, RePelisHD 9, DoramasFlix 9, Cuevana 6 y
  One Pace 2. One Pace es un MP4 directo, sin anuncios ni página del proveedor, y aun así se cierra.
  Una página pesada no basta para explicarlo.
- **No lo provoca el servicio:** en los 2 minutos anteriores a cada cierre con la TV encendida no
  hay sincronización, reparación ni comandos (diagnóstico disponible desde el 15/11). Solo aparece
  la propia secuencia de cierre: iframe suelto, `about:blank` y `target_closed`.
- **Lo que hace Holy en la TV es ligero:**
  - El inspector no guarda respuestas (`Network.enable` con búfer 0).
  - La consola de las páginas está desactivada.
  - La memoria JS del reproductor se mantiene en unos 10 MB hasta el cierre.
  - El inicio de Holy ocupa unos 48–60 MB.
  - El trabajo de fondo es un latido de la reserva y un vigilante, cada 5 s.
- **La TV, leída en modo de solo lectura:**
  - `oom_kill 0`.
  - Unos 200 MB disponibles de 1.2 GB.
  - Unos 380 MB de swap en uso.
  - Memoria de vídeo (CMA) con 27–36 MB libres de 594 MB.
  - Netflix, AirPlay y Alexa precargados.
  - Las apps web suman 146 MB.
- **La causa no se puede confirmar:** la TV rechaza al usuario de desarrollador las consultas al
  gestor de memoria (`getCurrentMemState`), al estado de encendido (`getPowerState`), a la app en
  primer plano y a su registro (`journalctl` sin datos). La causa más probable sigue siendo que el
  sistema cierra la app cuando le falta memoria, pero no está demostrada.
- **«Antes no pasaba»:** los registros ya muestran cierres desde el 31/10 (Amadeus 31/10 y 02/11).
  No hay registros anteriores para comparar.

**Retomar tras el cierre:**

- Desde el 08/12 funcionó dos veces: One Pace 08/12, provocado, y City Hunter 09/12.
- Mr. Robot (10/12) no se retomó: la regla exigía vídeo visible y avanzando.
- One Pace (11/12) se reabrió a los 25 s, pero la TV se estaba apagando y salió de la red a los
  37 s.
- Dos cierres al abrir (13/12 y 14/12) y uno tras un atasco (13/12) quedaban fuera de la regla.

## 3. Cambios (0.9.37, servicio de Windows reiniciado 15/12 08:39 UTC)

1. **Retomar más casos** (`closeVerdict`, `scripts/holy/holy-bridge.mjs`):
   - Ahora también se retoma un cierre mientras el título se resuelve o se abre, y uno durante un
     cambio de servidor por atasco.
   - No se retoma si el usuario salió, pausó, tenía la app oculta hace más de 3 s o estaba en los
     créditos.
   - El registro `player-disconnected` guarda `resume`: `yes` o el motivo para no retomar.
2. **Memoria de la TV durante el vídeo:**
   - Cada 30 s, una lectura de `/proc/meminfo` y de la memoria de `WebAppMgr` por la sesión SSH
     reservada, con `TV_MEMORY_COMMAND`. Comprobado en la TV: responde con código 0.
   - Va en las muestras del incidente y en `player-disconnected`: `tvAvailMB`, `tvSwapFreeMB`,
     `tvCmaFreeMB`, `tvWebMB`, `tvAvailMinMB` y `tvMemoryAgeS`.
   - Hay como máximo una lectura en curso, y se detiene tras 3 fallos.
   - El próximo cierre dirá si la memoria estaba baja.
3. **Imágenes más ligeras:**
   - Cada tarjeta pide una copia de su tamaño (`&w=` en `/holy-api/img`) y el servicio la pide al
     sitio que publica tamaños: TMDB pasa de w1280 a w500 en las tarjetas horizontales, y One Pace
     usa el optimizador de Next, que la deja en 640 px WebP. Lo demás sigue igual.
   - Medido en la TV con las mismas 235 imágenes del inicio: **326 MB → 148 MB decodificados**
     (−55 %).
   - La foto de One Pace pasó de 108 KB a 10 KB.
   - Las pantallas antiguas, que no mandan `w`, reciben el original.
4. **Portadas de RePelisHD:**
   - El servicio rechazaba `img.repelishd.hair` (13/12) e `img.repelishd.ws` (15/12): 764 veces,
     97 portadas del catálogo.
   - Ahora se acepta cualquier servidor de imágenes con el nombre de un sitio de «Webs de Holy»
     (`siteBrands`).
5. **Pruebas:**
   - `test-holy-reopen` (13), `test-holy-robust` (35) y `test-holy-pause-ui` (10).
   - `npm test` y `playback:check` (58/10/3) correctos.

## 4. Otros errores del registro

- **DoramasFlix .beer:**
  - Sin títulos desde el 03/12, 74 errores.
  - Ahora redirige a `doramasflix.si`, con otro diseño de tarjetas y capítulos; el reproductor
    viene en `data-active-embed` (ok.ru).
  - Hay que rehacer su lector. La fuente principal `doramasflix.io` funciona.
- **Copias caídas:** `player-gone` de mxdrop y streamtape. Son copias que los sitios retiraron;
  Holy pasa a la siguiente.
- **Errores de páginas ajenas:** `plausible is not defined` y `mi.beraymoonway.com`. Son de los
  propios sitios y no afectan.
- **Ruido de pruebas en el registro:** `origin-refused` con `evil.example` y orígenes falsos son de
  pruebas corridas a mano fuera de `npm test`, que sí aísla con `HOLY_LOG_DIR`. Correr las pruebas
  sueltas con `HOLY_LOG_DIR` apuntando a una carpeta temporal.
- **Nota para pruebas en la TV:** navegar Holy desde una página HTTP a su `file://` empaquetado deja
  la página en blanco: WAM bloquea los archivos (`Access is blocked`, `ERR_BLOCKED_BY_CLIENT`).
  El servicio nunca lo hace. Para restaurar, usar el inicio servido
  `http://<computadora>:43190/holy/`. Pasó en esta prueba y se restauró en 2 min, con el
  salvapantallas puesto.

## 5. Pendiente

- Esperar un cierre real con la memoria registrada y decidir con datos. Si la memoria estaba baja,
  reducir lo que se pueda en la página del vídeo. Si no, la causa es otra.
- Rehacer el lector de DoramasFlix .beer → `doramasflix.si`.
- La Mac sigue con su versión anterior.
- El IPK de la TV sigue siendo 0.9.36, el del punto de control. El inicio 0.9.37 llega por HTTP
  cuando la computadora está conectada.
