# La TV cierra Holy en pleno vídeo · 2026-12-08

## Qué dicen los registros (Windows, 20/11–08/12)

- 24 cortes `player-disconnected` con el reproductor en marcha. Antes de cada uno el vídeo estaba sano: `readyState 4`, sin `MediaError`, 30–65 s de búfer, memoria JS 10–12 MB.
- Siempre la misma secuencia en `flight.log`: se suelta el iframe, la página principal pasa a `about:blank` y el inspector informa `target_closed`. Es un cierre **ordenado** de la app, no un fallo del render (`render_process_gone` no aparece nunca).
- Dos grupos, según lo que pasa después:
  - **La TV se apaga** (manual o apagado automático): a los 7–16 s deja de responder en la red. Unos 12 casos, muchos de madrugada.
  - **La TV sigue encendida y el usuario vuelve a abrir** el mismo título entre 9 s y 2 min después. 6 casos (24/11, 30/11, 02/12, 07/12 y dos el 08/12), en JKAnime y ok.ru (DoramasFlix). Son los que sacaban de la película.
- Ninguna parte de Holy ni del servicio cierra la app: `window.close` ya está bloqueado y no hay llamadas a `closeByAppId`.

## Qué dice la TV (lectura con el usuario de desarrollo, sin cambios)

- `oom_kill 0` desde el arranque: el kernel no mató nada.
- Existe el gestor de memoria de LG `com.webos.memorymanager` (consulta denegada al usuario de desarrollo). El informe del 02/11 lo buscó con otro nombre y concluyó que no existía.
- Memoria disponible: ~170 MB de 1.2 GB, con carga media ~30. El 02/11 el render de Holy usaba 209–295 MB durante la reproducción.
- No hay minidumps ni informes de `faultmanager`.
- Conclusión probable, **no confirmada**: el sistema cierra Holy por falta de memoria. No hay forma de leer su motivo sin root.

## Corrección (0.9.32+, servicio; no requiere IPK)

- La sonda del vídeo informa si la página está oculta. `recoverableClose` (`scripts/holy/holy-bridge.mjs`) da por accidental solo un `target_closed` con el vídeo visible y avanzando hace menos de 8 s, no pausado, no en los últimos 45 s y sin salida pedida.
- `LabRuntime.reopenAfterClose` (`scripts/lab-runtime.mjs`) espera 20 s (más que los 7–16 s de una TV que se apaga). Por la misma conexión SSH reservada lanza `com.lgapp.holy` y confirma `returnValue:true`. Como máximo 2 veces cada 15 min. Si la conexión con la TV se pierde o la toma otra computadora, no se reabre.
- Al conectarse de nuevo a Holy (reabierto por el servicio o por el usuario en menos de 3 min), el puente espera al inicio y vuelve a reproducir el mismo capítulo con su idioma, desde la posición guardada (cada 10 s). Queda registrado como `resumed-after-close`.
- Pruebas: `scripts/test-holy-reopen.mjs` (11), caso `tv-closes-holy-mid-video` en la matriz.

## Límites

- No evita el cierre: lo convierte en una pausa de unos 30–40 s que vuelve sola al mismo punto.
- Si al apagar la TV la red tardara más de 20 s en caer, Holy se abriría una vez en la TV apagada. Los registros no muestran ese caso.
- Salir de Holy con la X de apps recientes mientras el vídeo está visible se toma por un cierre accidental (una vez).
- Probado en la TV (08/12 12:53, Holy 0.9.32, servicio de Windows): con One Pace Romance Dawn 01 en latino en el s 313, un cierre del sistema (`ares-launch --close`, la misma secuencia about:blank → target_closed) se registró como accidental; el servicio reabrió Holy a los 34 s y el capítulo siguió en el s ~310. Aún no se ha observado un cierre espontáneo de la TV con esta corrección.

## 10/12: Mr. Robot no se retomó

- 23:59:38 UTC, Cuevana, s 1578 de 3659: vídeo sano (readyState 4, 61 s de búfer, sin pausa). `flight.log`: se suelta un iframe y `target_closed`; Holy volvió a estar abierto 2.5 s después (no lo abrió el servicio). No se registró `resumed-after-close`: `recoverableClose` lo descartó.
- Los registros no guardaban por qué. La explicación más probable, **sin confirmar**: la TV marca la página como oculta justo al cerrarla, y la regla rechazaba cualquier cierre con la última muestra oculta.
- Cambio: el puente guarda el último momento con el vídeo visible y avanzando (`session.shown`). Un cierre con la página oculta cuenta como accidental si el vídeo estaba visible hace menos de 3 s (`HIDDEN_GRACE`). Si se pulsó Inicio antes, la página lleva más tiempo oculta y no se reabre.
- `player-disconnected` ahora anota `resume` (`yes` o el motivo: hidden, paused, stale, credits…), `seenMs`, `seenPlaying`, `seenHidden` y `shownMs`. El próximo cierre dirá la causa exacta.
- City Hunter 17 (05:46 UTC) se cerró a 20 s del final: no se retoma por diseño (créditos).
- Pruebas: `test-holy-reopen` (11) y `npm test` correctos. Servicio de Windows reiniciado a las 00:07 UTC del 11/12, con la TV en el inicio de Holy. No se ha visto un cierre real con este cambio.
