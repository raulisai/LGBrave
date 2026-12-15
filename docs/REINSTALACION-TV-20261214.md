# Reinstalación de Luma y Holy · 2026-12-14

La TV LG75UR8750PSA volvió a Developer Mode con dirección192.168.1.98.
El servicio de Windows ya había actualizado su perfil y autenticaba por SSH;
no se modificaron llaves ni se volvió a vincular desde Codex.
Los puertos9922,9991,3000 y3001 respondieron. La lista inicial no mostró apps
de desarrollo.

Se conservó el árbol local existente (incluidos arreglos de One Pace, pausa y
reapertura aún sin commit). HEAD no tenía commits pendientes de origin/main.
Se ejecutó playback:check:54casos/10fuentes, suite completa y3builds correctos,
con huella estable 7491382967083c3c12da5747fecfebbeff7c3d03c2d75ba7fbeb29a1d21908d2.
Se empaquetaron los builds nuevos y se instalaron ambos IPK con la CLI oficial.
ares-install --listfull confirmó en la propia TV Luma0.9.2 y Holy0.9.32.
Los números de versión de las dos apps son independientes.

Prueba física: Luma abrió, con22botones, marcadores y buscadorGoogle conservados.
Holy abrió y mostró la conexión a Windows, con interfaz0.9.32. Se inspeccionaron
capturas locales de ambas interfaces. Doctor: healthy, sin reparaciones, perfil
correcto y retorno desde la TV a Windows HTTP200. Un solo runtime, fuera de
la app de Tienda, atiende la TV.

Antes de probar Google, el usuario pasó a Holy y comenzó a usar Buscar.
La prueba externa no llegó a navegar y no se reabrió Luma para interrumpirlo.
Holy quedó como estaba. No se probaron vídeo/pausa/cambio de servidor en esta
sesión; las54regresiones controladas no sustituyen esos ensayos físicos ni
acreditan cobertura general de Internet. La Mac estaba apagada.

Evidencia sanitizada y SHA256 de los IPK: evidence/holy/reinstall-20261214.json.
Capturas y logs de trabajo permanecen en .local, fuera de Git.
