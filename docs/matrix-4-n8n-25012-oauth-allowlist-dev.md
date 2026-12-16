# MATRIX-4: OAuth nativo y autorización Matrix en un MCP DEV

## Resultado y alcance

**GO técnico DEV para la opción autorizada**: un solo MCP Server Trigger v2.1 en
`n8n` **2.50.12 Community**, con `n8nOAuth2`,
`includeUserInOutput=true` y `requireExecuteAccess=false`, atendió a tres
miembros ordinarios ficticios por la misma ruta. A y B pudieron ejecutar
`remember`, `search` y `fetch` con propietarios Matrix distintos; C se autenticó
pero las tres operaciones fueron denegadas por el puente antes del backend.
El usuario enviado al puente provino de `toolInput.user.id` del trigger y no
de argumentos MCP. El puente resolvió ese UUID a un owner UUID y a una
credencial de backend individual, guardados sólo en el servidor. Se verificó
aislamiento A/B en la base desechable con RLS `FORCE`.

El [informe anterior](matrix-4-n8n-25012-single-mcp-dev.md) permanece intacto:
su NO-GO corresponde a `requireExecuteAccess=true` en Registered Community.
Esta prueba usa la opción distinta autorizada después. El laboratorio
no replicó la licencia Registered Community de la instancia instalada; por
ello el GO es **funcional DEV**, no certificación de esa licencia ni permiso
compartido de edición. No hay despliegue, piloto ni autorización de producción.

**Exposición residual:** C, con OAuth válido, pudo `initialize` y `tools/list`,
que revelaron tres nombres y esquemas genéricos. No pudo invocar ninguna
operación ni obtener datos. Este diseño cierra la autorización en `tools/call`,
pero no oculta el catálogo a usuarios autenticados. Si se exige ocultar incluso
los metadatos a C, esta arquitectura es NO-GO para ese requisito.

## Código exacto y fixture

El paquete local `n8n` declara 2.50.12. En el archivo
`@n8n/n8n-nodes-langchain/dist/nodes/mcp/McpTrigger/McpTrigger.node.js`
(SHA-256 `1e5ffb2569ea8f86ddc4fac91a2a4e4a31539bf11e94571a20a6ea9d72c95b18`),
`n8nOAuth2Auth` valida el token y devuelve `authResult.user`; el trigger construye
`toolInput.user` desde ese objeto, separado de `toolInput.body`. En
`n8n/dist/modules/oauth-server/protected-resource-resolvers/workflow-mcp-trigger-resource.resolver.js`
(SHA-256 `131dd7d006917217e70bba6c8f59ac6d0b0574743926468562ebd7db8b72bc15`),
`requireExecuteAccess=false` omite el requisito adicional de
`workflow:execute`. **Include User in Output** es una función del trigger;
no es *End-user credentials* Enterprise.

El [fixture del workflow](../tests/fixtures/n8n-native-oauth-single-dev.json)
contiene un único trigger y tres herramientas HTTP, un catálogo y una ruta
MCP sintética. El secreto interno es un marcador que se sustituye únicamente
en el almacenamiento desechable del laboratorio. Cada herramienta manda una
operación fija, el UUID de `$json.user.id` y una clave de solicitud con tiempo
y sufijo aleatorio.
Esta clave permite distinguir llamadas simultáneas; **no es el nonce de
seguridad ni se trata como secreto**. Los esquemas expuestos sólo contienen
argumentos funcionales, sin email, owner ni token.

El [puente DEV](../dev/matrix4-n8n-bridge.py) acepta sólo loopback, exige
secreto, UUID OAuth y owner UUID canónicos, estado activo, formato de token
individual y operación permitida; valida el cuerpo exacto y rechaza claves
JSON duplicadas. La provisión del fixture verificó en PostgreSQL que el hash
de cada token individual corresponde al owner configurado. En `/call` genera
con CSPRNG un nonce de 32 bytes,
registra de forma atómica la clave de solicitud y devuelve un redirect 307
local. En `/commit` consume el nonce una sola vez con un `UPDATE` condicional
atómico que liga usuario, operación y SHA-256 del cuerpo. La autorización se
revalida en ambas etapas. La ventana de la clave es 300 segundos, con hasta
2 segundos de adelanto de reloj; el registro se conserva 3 segundos más para
evitar reapertura en el límite. Sólo después del consumo se manda una
credencial individual al backend por socket Unix. El secreto interno, el
mapeo OAuth UUID → owner UUID, el estado activo y el token de backend están
en archivo privado del servidor; no aparecen en respuestas MCP ni logs.

El secreto interno se inserta en la definición privada del workflow del
laboratorio y es visible para quien pueda editarlo o exportarlo. El puente
confía en ese secreto y en el encabezado de identidad emitido por n8n; un
actor que obtuviera el secreto podría falsificar ese encabezado desde la
misma red. La prueba no concede acceso a ese secreto a los clientes A/B/C.
Esta custodia es suficiente para medir el diseño DEV aislado, pero requiere
otro mecanismo de atestación y rotación antes de una propuesta de producción.

## Ensayo reproducible y evidencia observada

La [prueba focal](../tests/n8n-native-oauth-single-dev.test.mjs) exige
`MATRIX4_DISPOSABLE=true`, rutas bajo `/tmp/matrix4-oauth-dev.*`, URL MCP
loopback y el paquete n8n 2.50.12. Para repetirla, preparar una instancia
n8n nueva con almacenamiento SQLite nuevo, crear un owner sintético y tres
miembros `global:member` sintéticos, sustituir el marcador del fixture con
un secreto aleatorio local, crear y activar ese workflow sólo en la instancia
temporal. Preparar un cluster PostgreSQL desechable con las migraciones
aprobadas `0000`–`0007` y `0010`, dos principals sintéticos, una credencial
distinta para cada uno, y el backend aprobado apuntando sólo a ese socket
PostgreSQL. El archivo de estado privado de la prueba contiene cookies,
registros OAuth, PKCE y tokens de A/B/C; el archivo privado del puente contiene
UUID OAuth → owner UUID, estado activo y token individual. Mantener ambos
fuera de Git y logs. Ejecutar SDK `auth()` con registro dinámico, authorize,
PKCE, consentimiento y token para cada miembro. Después ejecutar la prueba
con el SDK MCP usando esas rutas de laboratorio. Es destructiva sólo para
ese laboratorio: revoca C y desactiva A en la allowlist; para repetirla se
requieren identidades/tokens de fixture nuevos.

Observado en una sola red temporal con sólo `lo`, sin ruta de salida:

| Verificación | Resultado |
| --- | --- |
| OAuth SDK: registro, authorize, PKCE, consentimiento y token A/B/C | PASS; tres miembros ordinarios sintéticos, sin cuenta admin como cliente |
| Misma ruta: `initialize`, `tools/list`, `tools/call` | PASS; catálogo `remember/search/fetch` para A/B/C |
| Sin token, token inválido, token C revocado | HTTP 401 en `initialize` |
| C autenticado: `remember/search/fetch` | Tres rechazos 403; cero intentos de backend |
| A/B: `remember/search/fetch`, sesiones concurrentes y lectura cruzada | Propio permitido; memoria cruzada ausente/denegada |
| A envía `user`, `owner`, `owner_id`, `email` ajenos y claves duplicadas | Datos quedan bajo A; argumentos no eligen identidad |
| A eliminado de allowlist con OAuth aún válido | `tools/list` sigue visible; `tools/call` 403 antes del backend; B sigue operando |
| Reenvío exacto y dos solicitudes concurrentes con la misma clave | Una operación 200; repetición 409 sin intento de backend |
| Clave fuera de ventana y desafío vencido | 408 y 409 respectivamente, sin backend |
| Reinicio del puente con el mismo SQLite desechable | Replay anterior sigue denegado 409 |
| Rotación atómica del secreto interno | Secreto anterior 403; nuevo completa 307 → 200 |
| Operación no permitida, campo owner adicional, claves JSON duplicadas y secreto ausente | 403/400/400/403, todos antes del backend |
| RLS en fixture PostgreSQL | 11 tablas con `FORCE`; rol app sin `BYPASSRLS`; A ve sus 2 filas y 0 fuera de contexto; inserción cruzada y lectura de credenciales denegadas |

La ejecución **final** de la prueba focal emitió `NATIVE_OAUTH_DEV_PASS` con
`pass 1, fail 0`. El SHA-256 del puente bajo prueba fue
`617449899055e099dce3ef206150ca9144119c07a7a6a214703ca2d3efff64d9`;
la copia ejecutada y el archivo del checkout coincidieron. El fixture fue
`ea92a77fca5a8eebdd4ee7e470770be88aefd1cfaf98b0a63053dfa61961f8ba`
y el test `b7801272ddf84489850cf24aea3513cb1b348655afee12a984e202222818d682`.
La prueba es destructiva para el fixture OAuth/allowlist y no requiere repetir
la suite híbrida ni de worker.

El SQLite de replay conserva el estado tras reiniciar **ese mismo puente con
el mismo directorio**. No se comprobó replicación ni persistencia entre hosts,
directorios nuevos o pérdida de almacenamiento; tras perder el archivo, el
historial de replay se pierde. El sufijo de la clave n8n usa `Math.random()`,
que reduce colisiones pero no es CSPRNG; la seguridad del desafío de un solo
uso depende del nonce CSPRNG del puente y del secreto privado. Una llamada
legítima puede fallar cerrada si hay colisión de clave, desfase de reloj o
fallo después de consumir el nonce. El cliente puede reintentar con una clave
nueva, pero `remember` no promete exactamente una ejecución frente a caídas
después de enviar la operación al backend. No se declara aptitud de producción.

## Aislamiento, salud y siguiente paso

Se usó el paquete exacto de sólo lectura y almacenamiento nuevos. Los
límites finales fueron n8n 1400 MiB/150 % CPU, puente 128 MiB/50 %, backend
256 MiB/75 % y PostgreSQL 700 MiB/100 %, todos con swap máximo cero. n8n y
el puente estuvieron en una red temporal con sólo loopback y sin ruta de
salida; backend y PostgreSQL usaron sockets privados. El backend vio el socket
de la base desechable, distinto del instalado. No se copió configuración,
licencia, base ni credenciales instaladas. `MemAvailable` fue 5.47 GiB antes
y mayor de 4.7 GiB durante la repetición final, por encima del umbral de
2 GiB. n8n instalado respondió 200 a salud y readiness; control y PostgreSQL
instalados siguieron activos y PostgreSQL respondió ready. Se detuvieron los
cuatro servicios temporales y se eliminó sólo su directorio desechable.
Después, la misma salud continuó y `MemAvailable` fue 5.33 GiB.

Revisión siguiente: decisión separada sobre la exposición del catálogo a C,
atestación del usuario nativo ante el puente, custodia/rotación de credenciales
y semántica de reintento de escritura antes de cualquier diseño de producción.
La prueba Community estándar no replica la licencia Registered Community;
no se infiere equivalencia de permisos adicionales. Este trabajo no cambia
licencia, servicios instalados, rutas públicas, bases externas, Jira ni GitHub
remoto.
