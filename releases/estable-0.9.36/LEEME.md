# Versión estable 0.9.36 · punto de control del 15/12/2026

Es la versión que estaba en uso y funcionando el 15/12/2026. Sirve para volver a ella sin revalidar
lo que ya se arregló: reaparición tras cierres de la TV, One Pace (reintentos, siguiente
preparado, menú de pausa), voz con el botón azul, Atrás rápido, servidores e idiomas en pausa.

| Pieza | Versión | Dónde |
| --- | --- | --- |
| Holy (app de la TV) | 0.9.36 | `com.lgapp.holy_0.9.36_all.ipk`: el mismo archivo instalado en la LG (su JS `index-DrenvXLt.js` coincide con el leído en la TV el 15/12) |
| Luma (navegador de la TV) | 0.9.2 | `com.lgapp.lab_0.9.2_all.ipk`: el mismo instalado el 14/12 |
| Servicio de Windows/Mac | 0.9.36 | etiqueta de git `estable-0.9.36` |

Comprobado antes de crear el punto de control (Windows, sin TV):

- `npm test`: correcto.
- `npm run playback:check`: correcto, con 58 casos, 10 fuentes y 3 compilaciones.
- Inicio de Holy compilado = `index-DrenvXLt.js`, el mismo que tiene la TV.
- CI de Windows y macOS: correcto en e1d463c.

## Comprobar los archivos

```sh
npm run stable:verify
```

## Volver a esta versión

1. **Servicio (Windows o Mac)**, en la carpeta del proyecto:

   ```sh
   git fetch --tags
   git switch -c volver-estable estable-0.9.36
   npm ci
   npm run build:all
   npm run desktop:restart
   ```

2. **Apps de la TV**, solo si la TV tiene otra versión. Hazlo desde una terminal normal, no desde
   Codex ni Claude, que son apps de Tienda. Requiere el modo desarrollador y la TV vinculada
   (`lg-lab`):

   ```sh
   npm run stable:install
   ```

3. Abre Holy con el control y comprueba que el servicio está conectado: `npm run desktop:status`.

Para regresar después a la versión más nueva: `git switch main`, luego `npm ci`, `npm run build:all`
y `npm run desktop:restart`.

## Qué no cubre

- La Mac estaba apagada y sin actualizar: aplicar el paso 1 también allí.
- Los cierres de la TV en pleno vídeo no están resueltos. Esta versión los convierte en una pausa
  de unos 30 s que vuelve sola al mismo minuto (docs/CIERRES-TV-20261208.md).
- **Fallo conocido, encontrado el 26/12:** si la computadora se apaga de golpe, el servicio de esta
  versión puede no volver a arrancar (`kill EPERM` en `.local/logs/desktop.log`). Está corregido en
  `main`. Al volver a esta versión, trae también el arreglo antes de reiniciar el servicio:
  `git checkout origin/main -- scripts/runtime-lock.mjs`.
- Las listas de filtros (`research/lists/`) se actualizan solas y no forman parte del punto de control.
