# MATRIX-4 #10297: límite de identidad n8n 2.29.10 → Matrix

## Resultado del análisis focal

El tag público oficial [`n8n@2.29.10`](https://github.com/n8n-io/n8n/tree/f8c878abe1dc9337e0c6971d3d70e86c061b68bd)
resuelve al commit `f8c878abe1dc9337e0c6971d3d70e86c061b68bd`. La
imagen fijada de ese mismo número de versión arrancó en el runner privado del
[preflight 48989916086](https://github.com/davilicius/matrix-memory/actions/runs/48989916086).
No se repitió su arranque ni la prueba SQL/semántica: el contrato de identidad
se evaluó antes de activar una llamada.

1. [MCP Trigger v2](https://github.com/n8n-io/n8n/blob/f8c878abe1dc9337e0c6971d3d70e86c061b68bd/packages/%40n8n/nodes-langchain/nodes/mcp/McpTrigger/McpTrigger.node.ts#L169-L266)
   llama a `n8nOAuth2Auth` y establece la identidad interna del trigger tras
   validar el bearer. El `workflowData` que entrega para una llamada de tool
   contiene `mcpToolCall` y `mcpMessageId`; no entrega el token autenticado ni
   una aserción firmada para un servicio posterior.
2. [La validación OAuth del trigger](https://github.com/n8n-io/n8n/blob/f8c878abe1dc9337e0c6971d3d70e86c061b68bd/packages/%40n8n/nodes-langchain/nodes/mcp/McpTrigger/n8n-oauth2-auth.ts#L41-L78)
   comprueba el token contra el recurso n8n. [MCP Client Tool](https://github.com/n8n-io/n8n/blob/f8c878abe1dc9337e0c6971d3d70e86c061b68bd/packages/%40n8n/nodes-langchain/nodes/mcp/shared/utils.ts#L333-L375)
   construye el bearer saliente con `getCredentials` del nodo (o el OAuth
   configurado allí), no con el token entrante del trigger. El código admite
   resolución dinámica de credenciales en otras configuraciones; no existe en
   este fixture una configuración aprobada que demuestre selección por usuario.
3. El [emisor OAuth de n8n](https://github.com/n8n-io/n8n/blob/f8c878abe1dc9337e0c6971d3d70e86c061b68bd/packages/cli/src/modules/oauth-server/oauth-token.service.ts#L52-L80)
   emite `sub`, `aud`, `client_id`, `jti`, `iat`, `exp` con el `JwtService` propio.
   Ese [servicio firma con secreto interno](https://github.com/n8n-io/n8n/blob/f8c878abe1dc9337e0c6971d3d70e86c061b68bd/packages/cli/src/services/jwt.service.ts#L60-L69)
   y la [revocación se comprueba en su registro de tokens](https://github.com/n8n-io/n8n/blob/f8c878abe1dc9337e0c6971d3d70e86c061b68bd/packages/cli/src/modules/oauth-server/oauth-token.service.ts#L175-L282).
   [Matrix](../services/mcp/oauth-verifier.mjs) exige RS256/ES256 verificable
   por JWKS y `iss`, `aud`, `sub`, `client_id`, `sid` por petición. Un bearer de
   n8n no satisface ese contrato ni debe compartirse como credencial del nodo.

**Decisión:** las interfaces estándar verificadas no aportan, en este montaje,
una procedencia criptográfica A/B por solicitud al proceso Matrix. No se
ejecutó la llamada pedida: habría convertido el token o cabecera del nodo en
una identidad compartida o habría simulado que atravesó n8n. Por ello no hay
PASS de A/B ni de revocación extremo a extremo y el hito 2 sigue NO-GO para
destino real. La existencia del modo `n8nOAuth2` prueba autenticación en el
trigger n8n, no delegación automática a Matrix. No se determinó si una
capacidad de credenciales dinámicas necesitaría licencia o configuración
externa; no se asumió su disponibilidad.

## Diseño mínimo para una futura decisión

Se necesita una interfaz soportada que entregue al puente el usuario
autenticado **por cada llamada** y conserve la revocación, o un componente de
identidad explícitamente autorizado que emita una aserción corta y firmada
para Matrix (audiencia exclusiva, sujeto A/B, cliente, sesión, expiración y
referencia de revocación). Matrix verificaría firma y grants antes de atender
la tool. Un token o cabecera común no cumple este contrato. Si la versión de
n8n no ofrece esa interfaz con la configuración y licencia disponibles, se
necesita decisión de arquitectura y autorización de David antes de desarrollar
el puente o cambiar versión/infraestructura. No se propone reutilizar secretos
de n8n ni modificar su servicio instalado.

Tras esa decisión, un único ensayo en runner desechable y red privada debe
activar un workflow sanitario, ejercer una llamada real n8n → Matrix por A y B,
comprobar nota propia solamente, revocar A y comprobar rechazo de A con B aún
activo. El proceso y los datos son desechables; parar contenedores y borrar
tmpfs/sockets revierte el ensayo. El cambio de este turno es sólo esta ficha
en el PR borrador y se revierte con su commit. Sin despliegue, ruta, cuenta,
backup, merge, piloto ni MATRIX-5.
