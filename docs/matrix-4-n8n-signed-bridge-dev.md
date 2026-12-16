# MATRIX-4: puente firmado por petición en DEV desechable

## Alcance y ruta probada

Autorización: MATRIX-4 comentarios #10300–#10302. Candidata: `services/mcp/dev-es.mjs`, perfil `pinned_es`. El puente del ensayo autentica un token OAuth sintético contra JWKS sintético, extrae `sub`, `client_id`, `sid` e issuer verificados y firma una prueba RS256 de 20 segundos para audiencia Matrix. Firma también nombre de operación, ID RPC y SHA-256 del cuerpo MCP. No toma identidad de argumentos de herramienta ni de una cabecera sin firma. La clave privada sólo existe en el proceso del runner; n8n recibe la prueba breve, nunca el token OAuth ni la clave.

El cliente del ensayo entrega la petición al Webhook de **n8n oficial 2.29.10 Community** (imagen fijada por digest). El nodo HTTP Request envía esa misma llamada MCP a un proxy de socket Unix privado; Matrix valida firma, audiencia, caducidad, operación, cuerpo y repetición antes del `makeHandler`. El gate existente consulta en PostgreSQL la sesión y el grant activos en cada petición y liga el backend al dueño con RLS. `Respond to Webhook` conserva el código HTTP de Matrix. El proxy cuenta cada reenvío y su código sin guardar cabeceras ni cuerpos.

Todo corre en GitHub Actions sobre dos contenedores `--network none`, sin puertos publicados, PostgreSQL temporal con roles separados y datos A/B ficticios. El propietario n8n para activar el workflow se crea sólo en su tmpfs con contraseña aleatoria no registrada. Se desactiva el guardado de ejecuciones y el tmpfs se elimina. El script verifica al salir que ambos contenedores y el directorio de sockets desaparecieron.

## Prueba y lectura del resultado

`node --test services/mcp/bridge-proof.test.mjs` verifica firma, vínculo al cuerpo, caducidad y rechazo de repetición. `bash tests/n8n-signed-bridge-dev.sh` monta el ensayo focal desde migraciones versionadas y ejecuta `tests/n8n-signed-bridge-dev.test.mjs`. La prueba requiere que cada acceso válido incremente exactamente una vez el contador del proxy n8n→Matrix y reciba el resultado MCP. Comprueba: A/B crean y leen su nota, ambos cruces de cuenta se rechazan, se revoca la sesión A en la base temporal, A recibe rechazo, B sigue leyendo, una prueba inválida recibe rechazo. La evidencia previa del modelo, cola y pgvector se reutiliza; aquí no se evalúan embeddings ni búsqueda.

Run focal inicial que pasó antes de endurecer limpieza: [49000055836](https://github.com/davilicius/matrix-memory/actions/runs/49000055836), commit `480ebb403761e5b20d1b09ef037eff1ffa144ec8`, 7 llamadas válidas vía n8n, A/B y revocación PASS. El run de HEAD tras verificar limpieza queda como autoridad final de CI.

## Límites y siguiente paso

El puente es una función de ensayo en el runner, no un servicio instalado ni una integración de IdP real. La ruta usa Webhook y HTTP Request oficiales de n8n para transportar una llamada MCP; no atribuye identidad al MCP Trigger de n8n ni usa licencia Enterprise. El socket `0666` sólo existe dentro del directorio privado del runner montado en n8n; para un despliegue harían falta un canal de servicio restringido y una política de custodia/rotación de claves, además de confirmar IdP, red, auditoría y entrega del JWT por petición. No se probó el destino real, cuentas reales ni el modelo en esta llamada focal. La autorización #10302 cubre sólo DEV; el siguiente paso real requiere una decisión y autorización específicas sobre topología, custodia de la firma y operación en el destino antes de cualquier instalación, merge, piloto o MATRIX-5.
