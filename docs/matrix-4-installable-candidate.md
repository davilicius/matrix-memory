# MATRIX-4: candidata instalable, desactivada por defecto

Alcance: PR #12 borrador. Decisiones Jira MATRIX-4 #10311 y #10348: instancia
PostgreSQL exclusiva en VM103 aprobada como diseño; instalación, n8n y acceso
real no autorizados. El código no crea una cuenta, ruta ni permiso por arrancar.
La capacidad se decidirá antes de la primera cuenta. No hay datos reales.

## Componentes y frontera

Cliente MCP → gateway OAuth (socket Unix) → webhook privado de n8n Community
2.29.10 → HTTP Request en n8n → proxy loopback privado → socket Unix Matrix es
→ PostgreSQL 16/pgvector 0.8.7 exclusivo. La prueba de identidad se firma antes
de n8n y se verifica después de n8n. El gateway verifica JWT por issuer,
audiencia y JWKS y consulta estado activo por introspección en cada petición.
Si faltan los atributos del proveedor o falla la introspección, cierra acceso.
El token OAuth y la clave privada no entran en n8n. Matrix verifica firma,
audiencia, operación, ID y hash del cuerpo, consulta sesión y grant actuales
en su DB, y reserva el digest de la prueba de forma atómica en
`matrix_bridge.proof_nonces`. No guarda la prueba. Un reinicio del proceso no
borra esa reserva. La política de reconciliación con autoridad vigente ante
cualquier restauración futura no está implementada ni ensayada en este tramo;
acceso real permanece cerrado hasta su compuerta posterior.

`gateway.mjs` transporta el ciclo MCP al servidor Matrix, que negocia
`initialize`, `notifications/initialized`, `tools/list` y `tools/call`
usando el SDK ya fijado en la candidata. Cada POST autenticado cruza n8n;
gateway no inventa el catálogo. La ruta de producción necesita un proxy privado
del cliente previsto hasta el socket gateway, contrato de IdP y operación de
workflow n8n específicamente autorizados. El cliente del CI es el SDK oficial
`@modelcontextprotocol/client@2.4.0`, no el conector concreto de producción.
End-user credentials de n8n Enterprise/Preview no forman parte de esta ruta.

El perfil es `repository_pinned_dev` es con modelo público gte-small por
revisión y SHA-256 de seis archivos en `gte_small_dev.py`. El worker de servicio
sólo ejecuta lotes de cuatro, lease de 60 s y verificación de hashes, y queda
apagado por defecto. Esta candidata conserva la degradación y los límites
documentados en el PR: la equivalencia semántica con el origen vivo y el IdP
real no se deducen del ensayo. No se usan datos ni credenciales del origen.

## Reconstrucción DEV y evidencia

Desde un checkout limpio del HEAD del PR, GitHub Actions ejecuta
`.github/workflows/n8n-signed-bridge-dev.yml`: `npm ci`, instala el cliente
oficial de referencia fijado a 2.4.0 **sólo en el runner**, y corre
`bash tests/n8n-signed-bridge-dev.sh`. El runner usa imágenes n8n y pgvector
por digest, sin red ni puertos publicados, tmpfs y usuarios A/B ficticios.
La prueba verifica ciclo completo, catálogo, nota propia y cruce denegado
para ambos, revocación de A con B conservado, prueba inválida, y replay de una
prueba válida después de detener y reabrir Matrix sobre la misma DB efímera.
Cada mensaje autenticado incrementa el contador del proxy n8n→Matrix.
El trap comprueba contenedores y directorio de sockets ausentes. La suite de
semántica y carga anterior se reutiliza; esta prueba no la repite.

## Manifiesto, instalación futura y retirada

`deploy/matrix4/manifest.json` fija nombres, puerto, sockets y unidades.
`deploy/matrix4/install.sh --apply` es una operación **futura**, no ejecutada:
rechaza colisiones; crea exclusivamente el clúster 16/matrix4 en puerto 5543
sin TCP, roles propios sin privilegios globales y migrations versionadas;
copia código a `/opt/matrix4/current`, instala dependencias del lockfile y
unidades propias. No modifica 16/main, bases ajenas ni n8n, ni importa el
workflow. Deja PG nuevo detenido, unidades deshabilitadas y
`MATRIX_*_ENABLED=false`. Requiere autorización expresa previa de David y
una ventana. La instalación no equivale a activación.

Faltan en destino, por diseño, el modelo con hashes comprobados, selección de
IdP con introspección compatible, custodio que entregue clave privada de firma
y archivo de autenticación de introspección sin publicarlos, clave pública
Matrix, issuer/audiencias/kid, mapeo de acceso privado al socket gateway, y
workflow sanitizado `deploy/matrix4/workflow.template.json` con path nuevo
privado. Guardar, activar y comprobar ejecución n8n son pasos distintos.
Cualquier activación requiere autorización específica y preflight de capacidad
y salud; no se infiere de `--apply`. Si el IdP no aporta `sub`, `sid`,
`client_id`, `iss`, `aud` y estado activo coherentes, el gateway rechaza.

Retorno de exposición futuro: desactivar primero **sólo** el workflow Matrix
identificado por API n8n autorizada; ejecutar
`deploy/matrix4/remove.sh --deactivate` para detener/deshabilitar únicamente
gateway, proxy, backend, worker y clúster nuevo, y comprobar listeners/sockets
ausentes y n8n/16-main activos. El script no borra datos, claves ni objetos
preexistentes; la eliminación definitiva de los nuevos datos requiere decisión
separada. En DEV, el trap del runner elimina contenedores/tmpfs. No se realiza
respaldo ni restauración de ningún tipo en este tramo.

## Compuertas sin autoaprobación

El destino sigue NO-GO: falta autorización de instalación, capacidad con
presupuesto verificable, IdP real y dueño/revocación, custodia/rotación de firma,
ACL de entrada/salida, cliente concreto de producción, ventana y retorno.
El máximo de ~2 GiB propuesto no está demostrado bajo picos (#10315).
La existencia de scripts o flags no concede esas aprobaciones. La primera cuenta,
merge, piloto, corte y MATRIX-5 quedan fuera de este entregable.
