# MATRIX-4: un MCP n8n 2.50.12 para dos usuarios ordinarios

## Decisión focal

**NO-GO (IAM/licencia) para un único MCP Server Trigger v2.1 con dos usuarios
ordinarios A y B en Registered Community**, manteniendo `n8nOAuth2`,
`includeUserInOutput=true` y `requireExecuteAccess=true`. La edición no ofrece
una vía soportada para dar a ambos `workflow:execute` sobre el mismo workflow.
Por ello no se materializó un puente DEV ni se atribuye un PASS OAuth, MCP o RLS
de extremo a extremo. El backend, worker y RLS aceptados previamente no se
repitieron ni modificaron.

El [desglose oficial de ediciones](https://docs.n8n.io/deploy/host-n8n/community-edition-features/)
excluye proyectos de equipo y compartir workflows de Community. La licencia
gratuita Registered Community añade carpetas, depuración en editor y datos de
ejecución personalizados; no añade compartir. La
[guía de sharing](https://docs.n8n.io/workflows/sharing/) sitúa esa capacidad en
planes que la incluyen. La condición de esta decisión es la edición Registered
Community indicada para el destino; no se copió su licencia ni configuración a
un laboratorio.

## Evidencia del paquete exacto

Se inspeccionó el paquete local `n8n` **2.50.12** de sólo lectura. Rutas de abajo
son relativas a `node_modules/`; los hashes SHA-256 identifican los archivos
inspeccionados sin publicar rutas del host ni datos de una instancia.

| Componente | SHA-256 | Hallazgo |
| --- | --- | --- |
| `@n8n/n8n-nodes-langchain/dist/nodes/mcp/McpTrigger/McpTrigger.node.js` | `1e5ffb2569ea8f86ddc4fac91a2a4e4a31539bf11e94571a20a6ea9d72c95b18` | Ofrece `n8nOAuth2`, `requireExecuteAccess` e `includeUserInOutput`; el usuario de salida se construye de `authResult.user` después de validar el token. |
| `n8n/dist/modules/oauth-server/protected-resource-resolvers/workflow-mcp-trigger-resource.resolver.js` | `131dd7d006917217e70bba6c8f59ac6d0b0574743926468562ebd7db8b72bc15` | Con `requireExecuteAccess` distinto de `false`, el recurso exige acceso de ejecución al ID del workflow activo. |
| `n8n/dist/modules/inbound-auth-core/grant-authorization.js` | `8756c7e8ae0ff7fc02895247ea9acfe7e7086cc5529de0d4c2242871f95ca7e1` | Consulta `findWorkflowIdsWithScopeForUser(..., ['workflow:execute'])`; si el ID no aparece, deniega. |
| `n8n/dist/license.js` | `641aa2b844b24a1118be510445eabbac31425df05013af1c6d98d8a3f1dcca66` | `isSharingEnabled()` consulta la feature `feat:sharing` de la licencia. |

Además, `n8n/dist/workflows/workflows.controller.js` protege
`PUT /:workflowId/share` con `Licensed('feat:sharing')`. El permiso de ejecución
no se rebajó, y no se usó una cuenta de owner/admin como cliente A o B.

En el trigger v2.1, `n8nOAuth2Auth` obtiene el usuario autenticado;
`establishTriggerIdentity` recibe su ID y `toolInput.user` se forma a partir de
ese objeto, separado de `toolInput.body` y de los argumentos MCP. Esto es
**evidencia de código**, no una prueba funcional de inmutabilidad a través de
`initialize`, `tools/list` y `tools/call`. La salida tampoco es una aserción
firmada para el backend por sí sola. `Include User in Output` es una opción del
trigger; no depende de la función Enterprise *End-user credentials*.

## Reproducción y alcance de prueba

En una instalación aislada del mismo paquete, localizar `node_modules/` y
comprobar la versión con `node -p
"require('./node_modules/n8n/package.json').version"`. Verificar los cuatro
hashes con `sha256sum` y buscar las condiciones anteriores con `rg`. Consultar
las dos páginas oficiales enlazadas. La fixture previa
`tests/fixtures/n8n-mcp-preflight.json` se conservó intacta; su importación
inactiva de v2 en una versión anterior no prueba v2.1 ni la concesión a A/B.

**No se arrancó otro n8n**: una instancia sin la licencia Registered Community
no reproduciría esa edición, y copiar la licencia o la base instalada violaría
el aislamiento del ensayo. La imposibilidad de conceder el permiso compartido
en esa edición detiene el flujo antes de `authorize`/PKCE/token y de las
llamadas MCP. No se probaron tokens ausentes, inválidos, revocados, usuarios no
autorizados, reintentos ni la revocación A con B activo. Tampoco se hizo una
prueba nueva de `remember/search/fetch` ni de RLS con datos desechables: la
frontera IAM requerida no pasó. El resultado no modifica las pruebas previas
de backend y RLS; simplemente no las une al OAuth nativo de n8n.

## Diseño condicionado y siguiente paso

Si se autoriza una edición con proyectos compartidos o sharing, repetir **sólo
esta frontera** en una instancia y base desechables, con dos miembros ordinarios
y el mismo workflow. Verificar por SDK cliente el flujo OAuth real y las
llamadas MCP; observar la identidad server-side para A/B y los rechazos de
tokens y permisos. Luego, en el mismo laboratorio, mapear el UUID autenticado
de n8n a un propietario Matrix exclusivamente en servidor, emitir una
credencial propia de corta vida o una prueba firmada por petición, y comprobar
`remember/search/fetch`, cruce A/B y revocación. El cliente nunca debe elegir
owner, email, token de backend ni identidad mediante argumentos. La salida del
trigger sin este vínculo no autoriza el backend.

Alternativamente, decidir otra arquitectura de identidad que satisfaga dos
usuarios ordinarios y revocación sin depender del permiso compartido de n8n.
Ninguna opción implica compra, cambio de licencia, despliegue, piloto, merge o
trabajo en MATRIX-5 en esta intervención.

La inspección fue de sólo lectura. La salud del servicio existente respondió
correctamente antes y después; la memoria disponible permaneció sobre el
umbral requerido. No se creó almacenamiento temporal, cuenta, token, ruta,
workflow ni proceso de laboratorio que limpiar.
