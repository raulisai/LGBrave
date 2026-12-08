# La TV volvía a un Holy anterior y perdía «Mi cola» · 2026-11-11

## Qué pasaba

La Mac instaló en la TV Holy **0.9.31**, que trae «Mi cola» (botón amarillo, sección «Mi cola»). Ese código está solo en la Mac: no hay commit en GitHub. Windows tiene el código de GitHub (0.9.29).

1. **Pantalla anterior:** la app instalada (0.9.31) solo se ve al abrir Holy. Al terminar o dejar un vídeo, el puente del servicio navega la TV a la pantalla de la computadora que la atiende (`http://<computadora>:43190/holy/`). Atendida por Windows, esa pantalla era su build 0.9.29: sin «Mi cola». Para el usuario, «la TV vuelve a la versión anterior».
2. **Datos borrados:** Windows limpiaba el perfil compartido con una lista de campos conocidos (`cleanProfile`) y lo reescribía entero en la TV (`/tmp/luma-desktop-profile.json`, escrito por «djoker» a las 20:49) y en la sincronización directa. Todo campo nuevo de la Mac (la cola) desaparecía de esas copias. La copia local de la Mac no se tocó.
3. **Botón amarillo:** en Windows `POST /holy-api/queue` daba 404 sin explicación.

Windows no instala paquetes en la TV: el último IPK hecho aquí es 0.9.24 (06/11) y el servicio no tiene instalador automático.

## Cambios

- **Pantalla más nueva** (`scripts/holy/home-version.mjs`, `desktop/shared/desktop-host.mjs`, `scripts/holy/server.mjs`):
  - al abrir la conexión, el servicio lee por SFTP `appinfo.json` de Holy instalado en la TV;
  - si es más nuevo que `package.json` de esta computadora, copia sus archivos (solo lectura en la TV, ≤200 archivos, ≤8 MiB) a `.local/tv-holy/<versión>/` y los sirve en `/holy/`;
  - si esta computadora tiene la misma versión o una más nueva, sirve la suya. Se guardan las dos copias más nuevas.
- **No borrar lo desconocido** (`scripts/holy/taste-state.mjs`, `scripts/holy/library.mjs`, `desktop/shared/profile-state.mjs`, `desktop/shared/sync-protocol.mjs`):
  - los campos que esta versión no conoce, de la biblioteca y de `tasteMeta`, se guardan aparte (`foreign`, `foreignMeta`) y se escriben de vuelta exactamente donde estaban;
  - los de fuera de la biblioteca se conservan en memoria hasta la siguiente escritura;
  - sigue la regla de seguridad: un campo con enlace firmado, credencial o nombre sensible se descarta entero. Como máximo 24 campos y 256 KB;
  - la huella de sincronización se calcula sobre la forma que viaja. Sin campos nuevos queda igual que antes.
- **«Mi cola» en Windows:** responde 501 con «esta computadora aún no tiene «Mi cola»; trae los cambios de la Mac (git pull)». La TV lo muestra.
- **Aviso:** el estado y el Doctor dicen qué versión se sirve y por qué (`homeNotice`).

## Pruebas

`scripts/test-newer-holy.mjs` (8, en `npm test` y en la matriz `newer-holy-on-tv`):
- comparación de versiones;
- copia desde la TV con una versión más nueva;
- nada con la misma versión o una anterior;
- límites, sin carpetas a medias;
- `/holy/` cambia en vivo, y la cola responde 501;
- perfil de la TV con cola, marca en `tasteMeta` y campos externos devueltos intactos;
- secretos descartados;
- sincronización directa ida y vuelta con huella igual.

## Límites

- La copia de la pantalla no trae el servidor de la Mac. «Mi cola» se ve, pero no se puede agregar desde Windows hasta integrar 0.9.30/0.9.31 desde la Mac (commit y push en la Mac, `git pull` aquí).
- Lo que Windows sirve de la TV es la UI que instaló la Mac. Si esa UI pide otra ruta nueva, Windows la desconoce.
- Probado de forma controlada y con lectura real por SFTP de la TV. El paso por la pantalla de la TV se verifica en uso real.
