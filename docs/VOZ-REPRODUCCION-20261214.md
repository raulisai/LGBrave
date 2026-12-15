# Voz y controles de reproducción · 2026-12-14

Tras reinstalar, el usuario autorizó probar reproducción, pausa, capítulos,
idioma, servidor y Atrás; informó un fallo de voz. Árbol previo con cambios
locales conservado. Windows atiende LG192.168.1.98; un único interceptor.

## Voz

La TV expone webkitSpeechRecognition, aunque eso no asegura acceso al micrófono
del Magic Remote. La prueba del botón azul dejó «Escuchando…» sin respuesta
durante9.5s; el panel anterior solo terminaba por watchdog y mostraba un aviso
genérico de procesador de audio. No se capturaron audio ni transcripciones.

LG recomienda abrir un campo de texto y usar el micrófono del teclado o del
control: el sistema reconoce y devuelve el texto al input. Referencias primarias:
[soporte LG](https://www.lg.com/ca_en/support/product-support/troubleshoot/help-library/cs-CT52001643-1436488088544/),
[respuesta de desarrollo LG](https://forum.webostv.developer.lge.com/t/voice-search-button/27940),
[eventos del teclado](https://webostv.developer.lge.com/develop/guides/system-ui-visibility).

0.9.33 usa ese flujo en webOS: azul abre Buscar y enfoca el campo, con indicación
del micrófono de LG; no compite con el servicio de voz mediante Web Speech.
Input y change actualizan el texto y buscan con debounce. Los navegadores de
escritorio conservan SpeechRecognition. Cancelar/salir limpia reintentos y el
reconocedor; mantener azul pulsado no inicia solicitudes repetidas.
test-holy-voice compila las funciones reales con Svelte: TV con/sin constructor,
PalmSystem, texto dictado/change, debounce, escritorio, resultado y cancelación.

## Pruebas físicas en curso

One Pace, Baratie03: arrancó en el segundo616 guardado; en este ensayo se confirmó readyState4 y avance hasta675.598s.
Pausa real: panel con Seguir viendo, Anterior, Siguiente y Capítulos.
Mr. Robot (Cuevana): arrancó y reanudó cerca de1578s, pero quedó atascado en
1581.457s; dos intentos de recuperación no lo resolvieron. No se presenta como
reproducción sana ni como prueba de todos los proveedores.

Las vistas volvieron a Buscar durante las pruebas. Se solicitó confirmar si
el usuario estaba usando el control o si el cambio era espontáneo antes de
atribuir el resultado al menú. Idioma, servidor y lista de capítulos aún no
se dan por probados en esta revisión. Gate e instalación de voz pendientes.

## Cierre de esta etapa

Holy0.9.33 instalado y versión confirmada con listfull. Gate final55casos/10
fuentes/3builds, con huella estable 9160be737a09549da1aaeffe6bc536518c050f31fed3aafefb78fa0de2ee0bd5.

Atrás desde City Hunter volvió al inicio en2167ms. El usuario o una acción
ajena a la prueba volvió a abrir City Hunter17 antes de validar el teclado:
el ensayo de foco recibió DIV/sin input en el reproductor externo y no se
presenta como prueba del flujo de voz en el inicio. La lectura pasiva final
confirmó City Hunter17 avanzando en2552.686s/3847.139s,readyState4,sin pausa.
Se dejó esa reproducción intacta.

Pendiente coordinar control sin entradas simultáneas para confirmar teclado
LG/dictado humano, lista de capítulos y cambios reales de idioma/servidor.
Se preguntó si la pantalla cambiaba sola o si el usuario utilizaba el control;
no se presupone que una respuesta pendiente sea aprobación ni causa probada.
Las regresiones controladas de esos flujos siguen pasando; no sustituyen TV.
Evidencia sanitizada: evidence/holy/voice-controls-20261214.json.
