# Luma y Holy · LG webOS

**Código 0.9.32.** El estado de cada equipo y de la TV está en [SOUL](docs/SOUL.md).

Dos apps de TV con un servicio compartido en Mac o Windows:

- **Luma** (`com.lgapp.lab`): navegador, buscador, marcadores y barra de páginas.
- **Holy** (`com.lgapp.holy`): catálogo, búsqueda, episodios, idiomas, reproducción asistida y gustos.
- **Servicio de computadora**: motor de filtrado de Brave (`adblock-rs`), conexión con la TV, catálogo, biblioteca y sincronización entre equipos.
- **Holy web**: catálogo desde un navegador de la misma red; **Holy Companion** es opcional para el progreso de vídeos externos.

Las páginas y los vídeos se reproducen en la TV. La computadora asiste mediante CDP dentro de SSH; no transmite su pantalla ni actúa como proxy general del vídeo. Sin computadora, Luma pierde el filtrado de red asistido; Holy necesita el servicio. No es Brave completo ni garantiza eliminar toda publicidad.

```mermaid
flowchart LR
    R[Control remoto] --> TV[LG: Luma o Holy]
    PC[Mac o Windows activo] <-->|CDP por SSH| TV
    PC --> API[Catálogo web y API local]
    API --> B[Teléfono o navegador de la LAN]
    PC <-->|Biblioteca cifrada| P[Otra computadora emparejada]
    TV <-->|Páginas y vídeo| W[Sitios de Internet]
```

## Guías

| Necesitas | Documento |
| --- | --- |
| Instalar en Mac/Windows y vincular la TV | [Instalación y operación](docs/INSTALACION.md) |
| Entender arranque, filtrado, reproducción y datos | [Arquitectura y diagramas](docs/ARQUITECTURA.md) |
| Ver correcciones de seguridad y límites que quedan | [Endurecimiento](docs/ENDURECIMIENTO-20261107.md) |
| Consultar qué está probado y qué falta | [SOUL: estado vivo del proyecto](docs/SOUL.md) |
| Usar Servidor en pausa y el botón amarillo | [Servidor y Mi cola](docs/SERVIDORES-COLA-20261107.md) |
| Entender el gate y las pruebas físicas | [Protocolo de reproducción](docs/PROTOCOLO-REPRODUCCION.md) |

## Empezar

Requiere Git, Node/npm, una computadora y una LG con Developer Mode. Usa Node 24 mantenido para alinearte con CI; no copies dependencias entre sistemas ni omitas las de desarrollo: el servicio utiliza parte de ellas.

En Mac, desde una copia nueva del proyecto:

```sh
npm ci
npm run playback:check
```

En Windows, abre PowerShell normal desde el escritorio, en la carpeta del proyecto:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\windows\Preparar.ps1
```

El preparador Windows ya instala dependencias, compila e instala el control. Continúa con [la guía de vinculación e IPK](docs/INSTALACION.md#4-vincular-cada-computadora-con-la-tv). Generar una interfaz no la instala en la TV. Usa la IP actual y conserva las llaves fuera del repositorio.

Después de vincular:

```sh
npm run desktop:start
npm run desktop:status
npm run desktop:doctor
```

Abre Holy o Luma manualmente en la TV. Un equipo en `standby` está en respaldo, no necesariamente tiene un error. No ejecutes el laboratorio antiguo y el servicio común al mismo tiempo.

## Estado y límites

`npm run playback:check` ejecuta sintaxis, suite, casos documentados y los tres builds. Son pruebas controladas, no cobertura general de Internet ni de la TV. La cola es local a cada computadora; gustos, idiomas e historial sí se sincronizan.

Las descargas y redirecciones se comprueban, hay límites de memoria y la identidad SSH de la TV se fija tras la primera autenticación. Sigue pendiente autenticar a los equipos de la red local: el servicio es para una red de confianza, sin publicar puertos en Internet. [Límites](docs/ENDURECIMIENTO-20261107.md).

## Desarrollo

```sh
npm run dev               # Interfaz de desarrollo en loopback
npm run build:all         # Luma + Holy TV + Holy web
npm run playback:check    # Suite completa y tres builds, sin navegar TV
npm run package:holy      # Gate, build e IPK Holy
npm run package           # Gate, build e IPK Luma
npm run desktop:log -- 7  # Registro reciente de conexión
npm run holy:errors       # Informe de reproducción
```

Para trabajar en el repositorio, lee primero `docs/SOUL.md`, revisa los cambios locales y actualiza ese resumen al terminar. No modifiques firmware, arranque, particiones ni DNS. Una sola prueba que navegue la TV a la vez; fuera de una sesión en uso y restaurando sesión/buscador al terminar.

Licencias de las fuentes de referencia: [motor Brave](research/brave/LICENSE) y [recursos](research/brave/resources-LICENSE). Las evidencias históricas conservan su propio alcance y no deben presentarse como validación de la versión actual.
