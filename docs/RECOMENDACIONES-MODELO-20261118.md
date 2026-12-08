# Holy · modelo de gustos que aprende (2026-11-18)

**Qué cambia:** la fila «Recomendado para ti» pasa a ser **«Tu ranking · lo más probable que te guste»**: títulos numerados 1, 2, 3… por la probabilidad que calcula un modelo entrenado con tu historial, con el porcentaje y un motivo corto («1. 88 % · Por Christopher Nolan, acción 2000s, de Estados Unidos»). El porcentaje de todas las tarjetas sale del mismo modelo. Se probó con tu historial real en Windows; **no se probó en la TV** (ni reinicio del servicio ni IPK).

## Cómo funciona

Código: `scripts/holy/taste-model.mjs` (modelo), `scripts/holy/library.mjs` (`learned`, `ranking`, `match`, `modelSummary`), `scripts/holy/catalog.mjs` (fila `foryou`).

- **Hechos de cada título** (contables y con nombre): géneros, tipo × género, década, tipo × década, país (escrituras unificadas: «Ee. Uu.» = «Estados Unidos»), idioma/versión disponible, productora, tres actores principales (con peso por orden), director, saga (solo si la comparten dos títulos), calificación del sitio y premios/listas de crítica. La duración no se usa: el catálogo no la trae.
- **Señales del historial**: «me encanta» (peso 3) y «me gusta» (2); «no es para mí» (3, negativo); terminado o ≥ 60 % (series ≥ 40 min) con más peso si se repitió o se vieron muchas horas; empezado y en curso (0,6); película dejada antes del 15 % tras ≥ 2 min y sin retomar en un día (negativo 1,2; menos de 2 min no cuenta porque puede ser un reproductor roto); **lo que el ranking mostró en ≥ 3 sesiones sin abrirlo, o lo que quedaba por encima del que elegiste** (negativo suave). Los gustos elegidos en «Gustos» son el punto de partida de sus pesos. Las señales se desvanecen: vida media 150 días los votos y 75 lo visto.
- **Modelo**: regresión logística ponderada sobre esos hechos contra una muestra fija de 240 títulos del catálogo que no elegiste (aprendizaje positivo-sin-etiqueta). Se reentrena con todo el historial cada vez que algo cambia (~100 ms); por eso aprende al momento, y como el historial es lo que ya se sincroniza entre computadoras, **el mismo historial da el mismo modelo en Windows y en la Mac**. No hace falta factorización ni embeddings: hay un solo usuario, y esas técnicas aprenden de muchos.
- **Probabilidad**: Platt sobre puntajes fuera de muestra (4 particiones), con la proporción de títulos «de tu tipo» estimada por Elkan y Noto (2008). Antes se probó `g / c` y apilaba el 10 % del catálogo en 97 %; ahora el top va de ~95 % a ~57 % y la mediana del catálogo queda en ~26 %.
- **Ranking**: estrictamente por probabilidad; como máximo dos por franquicia (dos primeras palabras: «Dragon Ball …»); fuera lo ya visto o calificado, también con otro nombre (mismo año y director o protagonista: «Gladiator» = «Gladiador»), y fuera lo que no tiene géneros.
- **Guardado**: `.local/holy-taste-model.json` (pesos, lo que el ranking mostró y saltaste; sin enlaces firmados). Lo mostrado/saltado **no viaja** entre computadoras todavía; el resto se reconstruye del historial sincronizado.
- Sin modelo (menos de 3 títulos que gustaron, o antes de leer el catálogo) responde la afinidad anterior, que se conserva como `Library.affinity`.

## Medición con tu historial real

`npm run holy:model-eval` (`-- --save` guarda `.local/holy-model-eval.json`, que «Gustos» muestra). Fuera de muestra y en orden de tiempo: en tres fechas de corte se entrena solo con lo anterior y se ordena todo el catálogo; la respuesta son los títulos que viste o calificaste después. 33 «gustó» y 6 «no» retenidos, 448 candidatos por corte. 18/11 02:23:

| | modelo nuevo | afinidad anterior | azar |
| --- | --- | --- | --- |
| precisión@10 (aciertos entre los 10 primeros) | **23 %** | 13 % | 2,4 % |
| recall@20 (de lo que viste después, cuánto estaba en el top 20) | **35 %** | 24 % | ~4 % |
| puesto mediano de lo que te gustó | **71** | 140 | 224 |
| AUC frente al catálogo | **0,79** | 0,66 | 0,50 |
| AUC «gustó» frente a «no gustó» | 0,60 | 0,35 | 0,50 |

Lectura honesta:

- Mejora clara y medida frente al puntaje anterior, pero con pocos datos (3,5 semanas, 39 «gustó», 5 «no»): una variación de ±0,03 en AUC es ruido.
- **Separar lo que te gustó de lo que empezaste y no te gustó sigue siendo difícil** (0,60): con 5 «no» no hay con qué aprender bien. Cada «no es para mí» ayuda mucho.
- **Fuga corregida antes de medir**: la primera versión daba AUC 0,97 porque reconocía la *forma* de los títulos guardados (sin año ni calificación, abiertos desde búsquedas) frente a las tarjetas del catálogo. Ahora cada muestra del catálogo pierde un campo con la misma frecuencia que lo visto (año 35 %, país 74 %, calificación 65 %, reparto 47 %); `aucDislikedCatalogue` (0,72) vigila que no vuelva.
- **El techo lo pone el catálogo**: solo 26 de 118 títulos del historial están en el catálogo navegable; casi todo lo que ves llega por búsqueda. El ranking solo puede proponer lo que Holy conoce. De los 784 títulos de listas encontrados en tus sitios, solo 12 tienen géneros y por eso quedan fuera del ranking.
- La probabilidad no es «si la empiezas, te gustará»: es la de que sea de tu tipo entre lo que hay. El Brier (0,26) se mide sobre lo que sí elegiste, así que es aproximado.

## Pruebas

`scripts/test-holy-model.mjs` (16, registrada en `test-local.mjs`): hechos y países, etiquetas (voto, terminado, dejado, reproductor roto), saltados del ranking, aprendizaje y calibración no saturada, determinismo, la fuga de forma, gustos como punto de partida, motivo («Por Denis Villeneuve, ciencia ficción…»), Platt monótono, ranking numerado con franquicias y sin repetir con otro nombre, aprendizaje continuo (saltado baja, voto nuevo sube), guardado y reinicio, medición temporal, renumerado por sección y respaldo sin modelo.

## Para verlo en la TV

1. Con Holy cerrado en la TV: `npm run desktop:restart` (servidor). La TV instalada (Holy 0.9.31 de la Mac) ya muestra la fila nueva, el número dentro del motivo («1. 88 % · …») y el porcentaje.
2. El número grande sobre la tarjeta y las líneas «Aprendido de…» / «Medido con lo que viste después…» de «Gustos» están en `src/Holy.svelte` y `HolyWeb.svelte`; en la TV necesitan IPK, que hoy **no** debe instalarse desde Windows (bajaría la TV de 0.9.31 a 0.9.29; ver SOUL, pendiente 0).

## Pendiente

- Completar géneros de los títulos de listas encontrados (772 sin géneros) para que puedan entrar al ranking.
- Sincronizar lo mostrado/saltado entre computadoras (hoy local).
- Repetir `npm run holy:model-eval -- --save` cuando haya más historial; con más «no» valdrá la pena revisar regularización (`SETTINGS.l2`) y pesos de las señales.
