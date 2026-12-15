# Menú de pausa en One Pace y lista de capítulos · 2026-12-09

## Qué pasaba

El usuario veía One Pace en la TV (Romance Dawn 01, 07:26–07:28 UTC). Al pausar, el menú
salía «mal», y al pulsar «Capítulos» el vídeo volvía a reproducirse en vez de abrir la lista.
El registro tiene seis pares `pause-hold` → `pause-released` en 30 s. Cada intento de usar el
menú reanudaba el vídeo.

La causa está en `flight.log`. La TV rechazó el estilo del menú con «Refused to apply inline
style because it violates the following Content Security Policy directive», y también la
imagen de fondo (`50-still…jpg`).

Los archivos de pixeldrain (`/api/file/<id>`) se sirven con
`Content-Security-Policy: default-src 'self'; script-src 'none'`. Esa política bloquea el
elemento `<style>` con el que Holy dibuja sus capas:

- **Menú de pausa:** se dibujaba sin diseño.
- **Clics:** sin `pointer-events:auto` en los botones, el clic atravesaba la capa y llegaba al
  `<video>`, que se reanudaba.
- **Cortina de carga y aviso de regreso:** también se dibujaban sin diseño.

Comprobación en un navegador con la misma CSP:

| Método | Ancho del botón (debía ser 333 px) |
|---|---|
| `<style>` | 16 px, regla ignorada |
| Hoja construida (`CSSStyleSheet` + `adoptedStyleSheets`) | 333 px, la regla se aplica |

Las hojas construidas no están sujetas a `style-src`.

## Cambios

### Estilos permitidos por la CSP

En `page-scripts.mjs`, el menú, la cortina y el aviso «Volviendo al inicio…» usan hoja
construida. Si el navegador no la tiene, siguen usando `<style>`.

### Imágenes en los archivos de pixeldrain

`directVideoFile` (`holy-bridge.mjs`) reconoce solo `https://pixeldrain.(net|com)/api/file/<id>`.

- Solo para esa dirección se activa `Page.setBypassCSP` antes de navegar. Así se ven la
  imagen del siguiente capítulo y el fondo de la cortina.
- Esa página es un MP4 sin código propio.
- Al abrir otro servidor, o al volver a Holy, la política vuelve a aplicarse.

### Menú de pausa rediseñado

- **Arriba:** «EN PAUSA», el título, la parte y una barra de tiempo (13:39 · 17:57 ·
  «quedan 4 min»).
- **Abajo:** botones grandes con iconos dibujados en SVG. Antes eran emojis que la fuente de
  la LG no siempre tiene. «Siguiente» lleva la imagen de la parte que sigue.
- **Control con flechas:**
  - El menú abre con «Seguir viendo» iluminado, así que OK reanuda igual que en el
    reproductor.
  - ← → eligen y OK acepta.
  - ↓ devuelve las flechas al reproductor y ↑ vuelve al menú.
- **Puntero del control mágico:**
  - Al pasar el puntero se ilumina la opción, y OK elige esa.
  - El clic se detiene en el botón y ya no llega al vídeo.
- **Ayuda:** las teclas se muestran como teclas.

### Lista de capítulos

**Imágenes**

- `onepace.net` no estaba en la lista de dominios del proxy de imágenes. Respondía 403, en la
  TV y en Windows, y por eso las tarjetas salían grises.

**Tarjetas**

- Número de parte grande y el nombre propio de la parte. El arco ya es el título de la fila,
  así que la tarjeta no lo repite.
- Se quitó el «One Pace» repetido que se encimaba.
- Cada parte muestra su propia descripción en la vista previa.

**Progreso**

- `/holy-api/episodes` devuelve el progreso de la serie (`progress`).
- La parte a medias lleva su barra y «Quedan N min». En la vista previa: «Continuar desde
  13:39».
- Las anteriores salen atenuadas con ✓ «Visto». Tras una parte terminada, la siguiente lleva
  «Siguiente».
- Cada arco dice «N capítulos», «N vistos» o «visto».

**Abrir la serie**

- Desde la tarjeta de la serie, la lista abre en la parte a medias o en la siguiente.

**Teclas de la vista previa**

- La línea de teclas ya no se parte en dos renglones.

## Pruebas

**Pruebas nuevas:** `scripts/test-holy-pause-ui.mjs`, 8 comprobaciones:

- La hoja construida, sin `<style>`, y el respaldo `<style>`.
- Foco inicial, tiempo, imagen, iconos SVG y textos.
- El clic se detiene en el botón; el puntero mueve el foco.
- La cortina también usa hoja construida.
- La excepción de CSP solo para pixeldrain, y se retira al cambiar de servidor.
- Las marcas de visto, a medias y siguiente, y los nombres cortos.

**Pruebas actualizadas:**

| Archivo | Qué cambió |
|---|---|
| `test-holy-robust.mjs` | El menú abre iluminado, el puntero ilumina opciones, una opción inexistente se ignora y `onepace.net` está en el proxy |
| `test-holy-versions.mjs` | Busca el icono SVG en vez del emoji |
| `test-holy-onepace.mjs` | Cada parte trae su descripción |

**Resultados:** `npm test` correcto y `npm run playback:check` correcto (10 fuentes, 54 casos).

**Capturas a 1920×1080 en Windows:**

- Menú sobre una página con la CSP de pixeldrain.
- Lista de One Pace servida por el servicio real, con imágenes, número, «Quedan 4 min» y
  descripción.

## Qué no se probó en la TV

Al terminar, el usuario estaba usando la TV: vio Mr. Robot hasta las 07:52 UTC y Holy se
reconectó a las 07:53. No se navegó la TV.

- El servicio de Windows ya sirve el código nuevo. Se reinició a las 07:41, con la TV en el
  inicio de Holy y sin reproducir.
- La pantalla nueva carga en la siguiente visita al inicio.
- **Pendiente con el control:** pausar One Pace y elegir «Capítulos», «Siguiente» e «Idioma»
  con las flechas y con el puntero.
- La Mac sigue con el código anterior.

## Revisión del 09/12 por la noche: menú que no salía y «Siguiente» fallido

Fuente: `.local/logs/holy-playback.jsonl` y un registrador pasivo en la página de la TV (solo lectura).

- **«Siguiente» fallido:** onepace.net respondió 403 al pedir la parte 22 (08:19 UTC) y la 23 (08:48 UTC);
  la misma parte abrió bien minutos después. Es un rechazo pasajero. Arreglo: reintentos (1.5 s y 4 s)
  ante 403/408/425/429/5xx/tiempo agotado en `onepace.mjs`, y la parte siguiente se resuelve 2 min antes
  del final (`NEXT_PREPARE`, evento `next-prepared`) en el idioma que se está viendo.
- **Menú de pausa que tardaba o no salía (07:53:54):** `showPauseCard` esperaba la búsqueda de
  anterior/siguiente; con One Pace eso descarga la página de arcos (5 MB) y podía tardar o fallar.
  Ahora espera como máximo 400 ms y agrega los botones cuando llegan.
- **«Pausa → reanuda en 1 s»:** no son pausas del usuario. Ocurren al arrancar, mientras Holy lleva el
  vídeo al segundo guardado (posición 2 → 235, 6 → 60). No hace falta arreglo.
- **Imagen de «Siguiente»:** onepace.net niega sus imágenes con referer de pixeldrain (403); ahora pasan
  por `/holy-api/img`.
- **En la TV (03:53 UTC del 10/12, City Hunter en ok.ru):** el registrador vio el menú dibujado
  (`holyCard=1`, `#holy-end` presente). Con One Pace no se ha vuelto a probar.

Pruebas: `test-holy-pause-ui` (10), `test-holy-onepace` (9), `npm test` correctos. Estos arreglos no están
activos: hace falta reiniciar el servicio de Windows cuando la TV no esté reproduciendo.
