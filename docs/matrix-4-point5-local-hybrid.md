# MATRIX-4 punto 5: embeddings locales y búsqueda híbrida

Estado: integración sintética en el backend común local de Matrix, sin autoarranque,
ruta pública, workflow, credencial real, piloto ni merge. Se reutilizó la
evidencia DEV de MATRIX-4 #10277/#10280 y el backend del punto 4; las pruebas
nuevas se limitaron al destino. No se aplicó `0008_pinned_dev_embedding.sql`.

## Contrato instalado

- `0011_pinned_local_embedding.sql` agrega a la caché de consultas la revisión
  del modelo y `matrix_jobs.complete_pinned_local`. La función valida lease,
  token, propietario, hash y 384 dimensiones antes de escribir una memoria o
  consulta; marca un job obsoleto sin escribir un vector. Se ensayó con
  `BEGIN`/`ROLLBACK` antes de aplicarla en una transacción propia como
  `matrix_owner`, únicamente en la base aislada de Matrix.
- El login peer nuevo del worker sólo conecta a esa base y hace `SET ROLE`
  hacia `matrix_embedding_worker`, sin heredar privilegios. El login no puede
  conectar a la base administrativa del mismo clúster. El propietario de
  tablas y funciones sigue `NOLOGIN`; RLS forzada sigue en las 11 tablas.
- El backend conserva la credencial opaca individual del punto 4, ligada en
  servidor a un propietario fijo y consultada por solicitud. El perfil
  `repository_pinned_local` usa la búsqueda española FTS + similitud
  pgvector coseno con los pesos RRF versionados de `0007_portable_recall.sql`.
  Sólo lee vectores listos de esa revisión, hash y propietario. Una memoria
  pendiente participa por texto y produce `coverage: partial`; una revisión
  incompatible, consulta sin vector o worker detenido produce `text_fallback`.
  Un conflicto de serialización en `search`/`resolve_current` se reintenta
  como máximo dos veces; las escrituras no se reintentan automáticamente.
- Worker único, manual, hasta cuatro jobs secuenciales por ejecución y lease
  de 60 s. El proceso verifica los seis tamaños y SHA-256 antes de conectar,
  usa ONNX local FP32, `mean` pooling, normalización L2 y 512 tokens como
  máximo. La inferencia se ejecuta con carga de modelos remotos deshabilitada
  y acceso IP denegado. Sólo se descargaron los seis archivos de datos
  públicos de la revisión fija; no se descargó ni ejecutó código del modelo.
  El [modelo público](https://huggingface.co/Supabase/gte-small/tree/93b36ff09519291b77d6000d2e86bd8565378086)
  declara licencia MIT. `@huggingface/transformers` 3.8.1 declara Apache-2.0;
  `onnxruntime-node` 1.21.0, MIT. Se reutilizaron dependencias locales
  fijadas por `package-lock.json` en un runtime separado de usuario no-root.
  El ONNX tiene 133093490 bytes y SHA-256
  `398a29991324e0b383afa13375d681ced3079c83e097fb1ebd9290d7498523b3`;
  los otros cinco pins están en `gte_small_dev.py`. Ni pesos ni credenciales
  se versionan.

## Pruebas exactas en destino

`node tests/local-pinned-integration.mjs` terminó PASS. A/B ficticios
guardaron dos notas idénticas de coche y el worker produjo dos vectores de
memoria y tres de consulta de 384 dimensiones; ninguna fixture escribió
vectores. «automóvil descompuesto» tuvo cero resultados FTS y recuperó la
nota propia por semántica. «coche averiado» dio un resultado textual antes
del worker y luego `hybrid_pinned_local` con señal semántica y textual.
`resolve_current` mantuvo el aislamiento; A y B nunca vieron el ID ajeno.
Una memoria A pendiente dio `coverage: partial`, mientras B siguió completa.
Una consulta sin worker dio `text_fallback`; cambiar sólo la etiqueta de
revisión de una fila ficticia dio fallback para A y conservó híbrido para B.
Se rechazó un token de lease incorrecto; el reintento liberó el lease,
conservó `attempts=1` y difirió el job. La revocación de A fue inmediata y B
continuó. Seis solicitudes concurrentes acotadas respondieron 200, con
latencia máxima observada de 92 ms en la corrida final. La prueba eliminó todas las identidades,
credenciales, memorias, fuentes, caché de consulta, historial y jobs:
`0,0,0,0,0,0,0`. La prueba de modelo ausente salió antes de reclamar un job.
`npm run check`, `node --check` y `git diff --check` pasaron. Una primera
corrida detectó reutilización de conexión inactiva en el cliente de prueba;
se corrigió con una conexión nueva por llamada. Una corrida posterior mostró
`40001` bajo concurrencia; el reintento acotado del backend lo resolvió.

## Capacidad y salud observadas

| Componente nuevo | MemoryHigh | MemoryMax | Pico observado | MemorySwapMax |
| --- | ---: | ---: | ---: | ---: |
| PostgreSQL Matrix | 640 MiB | 768 MiB | 62.6 MiB | 0 |
| Backend común | 192 MiB | 256 MiB | 49.5 MiB | 0 |
| Worker manual | 640 MiB | 768 MiB | 283.1 MiB | 0 |

El techo conjunto es **1.75 GiB**; los picos individuales suman cerca de
395 MiB, aunque no fueron simultáneos. Worker: `CPUQuota=50%`, un job a la
vez, hilos numéricos limitados a uno, cuatro jobs por arranque, sin timer ni
autoarranque. En 20 muestras durante la integración, MemAvailable mínimo fue
3,395,640 KiB, PSI `some avg10` máximo 0.00, `pswpout` no cambió y `pswpin`
subió cuatro páginas; swap de cgroup del worker 0. n8n `/healthz` y Control
`/health` respondieron 200 en las 20 muestras, con máximos de 3.75 ms y
1.48 ms. PostgreSQL principal y el de Matrix respondieron antes y después;
sus unidades siguieron activas. Ocho muestras posteriores mantuvieron
MemAvailable entre 3,676,588 y 3,833,412 KiB, PSI avg10 0.00 y swap del
host estable. Es una ventana corta y carga pequeña, no una prueba de capacidad
sostenida.

## Retorno y pendientes

Si el worker o la ruta híbrida falla, detener sólo el worker Matrix, retirar
la activación local del perfil fijado y volver a arrancar sólo el backend
Matrix con el artefacto previo del punto 4; comprobar `/healthz` y la prueba
`tests/local-backend-integration.mjs`. La columna y función nuevas quedan
inertes con el perfil léxico; su retirada física requiere revisión separada
si llegaran a contener datos. No reiniciar otros servicios ni el clúster
principal. El worker no tiene programación automática ni procesa colas sin
arranque manual.

La equivalencia con el runtime alojado y la relevancia general en español
siguen sin probarse. El modelo público está descrito como centrado en inglés;
la muestra ficticia no acredita negación, entidades o carga amplia. Quedan
pendientes identidad y revocación reales, custodia de credenciales, workflow
personal OAuth, recuperación cifrada y restore específico, aceptación DOT y
GO expreso de MATRIX-5 antes de datos reales o piloto.
