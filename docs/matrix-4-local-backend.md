# MATRIX-4: backend local con propietario vinculado a credencial

Estado del punto 4: componente local de prueba, sin autoarranque, cuentas reales, ruta pública ni workflow n8n. El punto 5 añadió un worker manual y búsqueda híbrida sobre la misma base dedicada; ver [resultado y límites](matrix-4-point5-local-hybrid.md). `0010_local_credentials.sql` es independiente de `0008_pinned_dev_embedding.sql` (sólo CI) y de `0009_bridge_replay.sql` (no instalado aquí).

## Contrato

- `POST /v1/call` sobre socket Unix privado recibe `Authorization: Bearer mx4_...` y `{ "operation": "list_recent", "arguments": { "limit": 10 } }`. No ofrece SQL ni método arbitrario. `GET /healthz` no revela datos.
- El servidor busca el SHA-256 del token en `matrix_auth.backend_credentials` por un rol lector separado. Exige credencial activa, no revocada, no vencida y principal activo. La fila fija un único `owner_id`; el cliente no puede indicar propietario, correo ni cabecera que cambie esa relación. Un cambio de propietario requiere emitir otra credencial y revocar la anterior.
- Cada operación usa el backend versionado con pool compartido acotado. El rol de aplicación es `NOINHERIT`, sin `SUPERUSER` ni `BYPASSRLS`; hace `SET LOCAL ROLE matrix_app_runtime` y `set_config('matrix.owner', owner, true)` dentro de la transacción. Las 11 tablas privadas conservan `FORCE ROW LEVEL SECURITY`. El contexto se descarta en `COMMIT`/`ROLLBACK` antes de reutilizar una conexión.
- El proceso corre como usuario de sistema dedicado, con acceso por peer únicamente a dos logins Matrix en la base dedicada. El socket tiene permisos `0660` y directorio `0750`; no existe listener TCP. El acceso al grupo del socket equivale a poder usar una credencial válida y debe concederse por separado. Comprometer el proceso o su usuario de sistema permitiría manipular sus sesiones SQL; el proceso es parte de la frontera de confianza.
- `deploy/matrix4/local-login-roles.sql` conserva el DDL de los dos logins sin contraseñas; `pg_hba` y `pg_ident` requieren dos entradas `local matrix ... peer map=matrix4_backend` limitadas al usuario de sistema `matrix_backend`, antes del rechazo general. Nunca se concedió CONNECT a otras bases.
- En el punto 4 se usó `repository_projection` léxico. El punto 5 activa `repository_pinned_local` con la migración persistente `0011` y worker manual; la búsqueda híbrida probada sigue sin autorizar un piloto.

## Custodia, revocación y rotación

Generar cada token mediante CSPRNG (32 bytes; `mx4_` más base64url), entregarlo sólo al responsable futuro por una vía autorizada y guardar únicamente su hash SHA-256 en la base. No registrar el token en argumentos de shell, logs, Git, workflow ni salida de pruebas. Las dos credenciales de integración se crean sólo en memoria del proceso de prueba; el `finally` elimina los principales y todas sus filas dependientes. Para revocar, marcar la fila `active=false, revoked_at=now()`; el lookup consulta la base en cada solicitud, sin caché. Para rotar, crear una credencial nueva ligada al mismo propietario, probarla y revocar la anterior en una transacción administrada; no reutilizar tokens. No se ha designado custodio ni habilitado credencial de colaborador.

## Interfaz n8n posterior

La opción futura es un endpoint/workflow OAuth individual con `requireExecuteAccess=true`, permiso de ejecución comprobado y una credencial backend distinta por persona, vinculada a un propietario fijo. El OAuth del trigger no se toma como identidad verificable enviada al backend: n8n sólo usaría la credencial individual del workflow. Revisar permisos del endpoint, propietario y rotación antes de crear cualquier workflow o credencial real. El puente firmado DEV existente exige modelo y configuración de identidad que este paso no activa; no se reutilizó como vía de producción.

## Operación y recuperación

Arranque manual solamente; las unidades permanecen `disabled`. El presupuesto del punto 4 fue PostgreSQL `MemoryMax=768M` y backend `MemoryMax=256M`, con `MemorySwapMax=0` en ambos. El punto 5 agregó hasta `768M` para worker, también con swap de cgroup 0; techo conjunto 1.75 GiB. Detener únicamente el worker si falla salud o memoria; desactivar el perfil híbrido del backend si aparece una regresión, conservando el contrato del punto 4. Detener PostgreSQL dedicado sólo si ese componente causa presión y con revisión de actividad; no tocar el clúster principal. La reversión de código es revertir el commit de este tramo; retirar tablas, columna o roles exige una operación posterior específica. Antes de datos reales siguen pendientes la compuerta MATRIX-5, respaldo cifrado específico y restore aislado, aceptación semántica, OAuth/workflow individual y GO de David.
