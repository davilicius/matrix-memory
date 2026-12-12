# Matrix Memory — perfil autohospedado y multiusuario (propuesta)

Estado: especificación para implementación y revisión, no despliegue aprobado. Conserva el contrato de memoria 1.2 y las capacidades MCP 1.8.0. El número de la próxima versión se decide al cerrar las pruebas. No contiene topología, usuarios ni secretos de ninguna instalación real.

## Alcance por etapa

En **MATRIX-4** se desarrolla con datos sintéticos y se verifica la reconstrucción desde GitHub. No se requieren copias ni snapshots. En **MATRIX-5** se valida la recuperación de Matrix antes del primer dato real. Consultar la [guía de reconstrucción y recuperación](self-hosted-recovery-gate.md) para las pruebas y los criterios de cada etapa.

## Decisión de arquitectura

Separar el núcleo de memoria de los servicios gestionados de Supabase. PostgreSQL y pgvector continúan siendo la fuente de verdad; un servidor HTTP MCP en TypeScript/Node.js, un proveedor OAuth compatible con MCP y un worker Python de embeddings se ejecutan como servicios independientes. Un gateway HTTPS puede delegar la autorización a un proveedor de identidad y enrutar MCP, incluso si existe un orquestador n8n. n8n no es la base de datos ni el proceso que garantiza el aislamiento de recuerdos; tampoco se asume que por sí solo sea un servidor OAuth conforme.

```mermaid
flowchart TD
    A[Clientes MCP] --> G[Gateway HTTPS]
    G --> I[Proveedor OAuth]
    G --> M[Matrix MCP]
    M --> P[PostgreSQL + pgvector]
    W[Worker embeddings] --> P
```

### Mapa de dependencias observado en el código actual

| Componente actual | Destino propuesto |
|---|---|
| PostgreSQL, SQL canónico, RLS, FTS español, pgvector | PostgreSQL local; preservar semántica y pruebas |
| `matrix-mcp/index.ts`, `Deno.serve` | Adaptador HTTP Node; conservar lógica de protocolo y herramientas |
| `config.ts`, `oauth.ts`, `db.ts` y `access-db.ts` | Identidad verificada por solicitud, autorización por cuenta y cliente, pool acotado |
| Supabase Auth, `auth.uid()`, sesiones, consentimientos | IdP OAuth local y adaptador de identidad estable; políticas RLS con contexto transaccional |
| Edge Functions, Supabase.ai.Session('gte-small') | Worker local, modelo y revisión fijados, 384 dimensiones cuando sea compatible |
| pgmq, cron, vault y llamadas HTTP | Inventariar dependencias SQL; mantener pgmq si está disponible o implementar cola SQL equivalente con leasing y reintentos; secretos del sistema |
| OneDrive/SharePoint | Referencias y permisos del proveedor; bytes fuera de Matrix |

No portar a ciegas las 16 migraciones históricas ni usar el perfil educativo como base productiva. Generar un baseline limpio y reproducible a partir del esquema vigente verificado, con migraciones incrementales para el perfil autohospedado. Mantener los perfiles existentes sin alterar su comportamiento.

## Contrato multiusuario

El código actual fija `MATRIX_OWNER_ID` y usa un backend ligado a ese propietario. No basta hacer esa variable opcional. Introducir una identidad interna UUID estable por par (issuer, subject) autenticado y una política de alta administrativa; no confiar en el correo, nombre, argumentos MCP ni cabeceras enviadas por el cliente para determinar el dueño. Conservar los UUID históricos al migrar mediante mapeo comprobado.

- Autorización por (owner_id, client_id): reader, writer, manager; denegación por defecto, revocación efectiva en la siguiente solicitud. Los administradores pueden crear/desactivar cuentas y asignar aplicación/perfil, pero ello no les concede lectura ordinaria de memorias privadas.
- Instanciar un backend vinculado a la identidad comprobada por solicitud sobre un pool compartido acotado. No compartir identidad global ni crear pools ilimitados por usuario. Usar una transacción por operación con contexto local; garantizar que todo camino de lectura, escritura, búsqueda, asociaciones, caché de consulta, telemetría y sustitución aplica el mismo dueño.
- Rol DB de ejecución sin SUPERUSER, BYPASSRLS ni propiedad de tablas, RLS default-deny y FORCE cuando corresponda; roles separados para migración, autorización y worker. No ofrecer SQL ni acceso directo a DB a clientes. Si se usa GUC como contexto, solo el backend confiable puede conectar y establecerlo, nunca el cliente; auditar grants, funciones SECURITY DEFINER y search_path.
- Aislamiento de filas, relaciones, claves idempotentes, cachés, archivos enlazados e historial de recuperación. Mantener sustitución atómica y semántica de fechas. No introducir espacios de memoria compartida en la primera entrega; su ACL requeriría otra especificación.

## OAuth e ingreso

Identificar primero quién emite hoy tokens, quién registra clientes, quién verifica sesiones y consentimiento y si el gateway termina OAuth o solo lo enruta. Adoptar un IdP mantenido que sea compatible con el cliente MCP objetivo; no fabricar un flujo OAuth casero. Fijar versión con compatibilidad comprobada. Implementar descubrimiento OAuth/protected resource metadata, autorización con PKCE, validación criptográfica de firma, emisor, audiencia/recurso, expiración, cliente y sesión/consentimiento efectivos; no aceptar tokens de otras APIs, tokens reenviados sin validar ni usuarios no provisionados. Mantener alta y revocación por invitación administrativa; documentar reautorización si cambia el emisor o endpoint. HTTPS obligatorio externamente; base de datos y workers solo en red privada. No registrar tokens, contenido de recuerdos ni identificadores personales en logs operativos.

## Embeddings y compatibilidad

Inventariar versión exacta, tokenización, truncamiento, pooling, normalización y dimensiones del modelo actual. Comparar en corpus sintético y muestra autorizada sin exportar texto privado. Mantener un solo espacio vectorial compatible: 384 dimensiones por sí solas no garantizan equivalencia. Si no puede probarse, generar embeddings y caché de consultas nuevos en staging, conservar los existentes en origen, comparar ranking y activar un índice/modelo coherente de forma atómica. Verificar workers de memoria y consulta, hash contra resultado obsoleto, reintento con backoff, lease/recuperación tras caída, cola de fallos, cuotas y métricas. Fallback textual explícito, no ocultar degradación. Mantener RRF, temporalidad, ortografía en español y expansión de grafo sin cambios funcionales innecesarios.

## Entregables de implementación

1. Inventario de instalaciones y recursos, solo lectura: PostgreSQL versión/extensiones/disco/RAM; Node/Python disponibles; servicios, puertos y gateway; obligaciones de OAuth; dependencias Supabase y clientes. Los resultados operativos se guardan de forma privada.
2. `profiles/self-hosted/`: baseline y migraciones, roles y políticas, fixtures sintéticos; instalación reproducible desde cero con datos sintéticos; configuración de ejemplo sin secretos.
3. `services/mcp/`: adaptadores HTTP, OAuth y DB, reutilizando herramientas y lógica 1.8.0; pruebas de contrato y concurrencia. Dependencias fijadas y lockfile.
4. `services/embeddings/`: worker con modelo/revisión fijados, controles de cola, telemetría y salud; dependencias reproducibles.
5. `deploy/self-hosted/`: servicios systemd o contenedores según entorno, configuración genérica de gateway, healthchecks, límites de CPU/RAM/conexiones, procedimiento de respaldo cifrado y restauración para MATRIX-5. No publicar inventario real.
6. `tests/`: suite de regresión anterior más pruebas de permisos multiusuario, OAuth, embeddings, reconstrucción y carga en MATRIX-4, migración y restauración en MATRIX-5.

## MATRIX-5 · Piloto y migración con autorización explícita

- Verificar la base y los roles dedicados ya preparados. Conservar intactas las demás bases y sus permisos. Probar la recuperación de Matrix con datos sintéticos antes de incorporar información real. Configuración y secretos fuera de Git.
- Solo para una migración de datos autorizada, generar una copia lógica consistente y cifrada del origen de Matrix. Inventariar tablas, filas por dueño, claves, relaciones, fuentes, versiones, grants, extensiones, colas y vectores. Ensayar restauración aislada. No copiar secretos de Auth/Vault ni tokens; migrar identidad con mapeo verificado y reautorizar usuarios.
- Cargar esa copia en un destino aislado autorizado. Validar conteos, integridad referencial, hashes de datos canónicos, vectores, resultados de consultas y preservación de IDs. Probar en dos usuarios sintéticos y luego piloto con cuentas nuevas autorizadas. Origen sigue activo; no duplicar escrituras sin diseño de reconciliación.
- Antes del corte: ventana acordada, detener nuevas escrituras en origen, transferir delta consistente y verificar, activar gateway y reconectar clientes si es necesario. No destruir origen. Si falla antes de admitir escrituras en destino, revertir ruta; después de admitirlas, congelar destino y reconciliar delta hacia origen antes de reabrirlo. Tener RPO/RTO acordados y restauración probada.
- No dar de baja Supabase ni migrar cuentas reales sin aprobación de promoción tras pruebas. Definir política de retención de backups, eliminación de cuentas, alta/baja y responsables operativos.

### Matriz mínima GO/NO-GO

| Área | Evidencia requerida |
|---|---|
| Contrato | 8 herramientas y roles 1.8.0; escritura idempotente y supersede atómico; búsqueda, asociaciones, contexto reciente y ortografía |
| Aislamiento | A y B con mismo event_key, IDs ajenos, relaciones cruzadas, búsquedas, filtros, paginación, historial, cachés; cero fugas; concurrencia y reutilización de conexiones |
| OAuth | Firma inválida, token vencido, emisor/audiencia ajenos, cliente sin grant, usuario inactivo, revocación, lote con herramienta prohibida: denegados; reconexión real de cliente |
| Worker | Embeber memoria/consulta, reiniciar con tareas pendientes, descartar hash obsoleto, fallos y reintentos, compatibilidad o reindexación comprobada |
| Operación | Instalación limpia, reinicio automático, métricas sin datos privados, límites y capacidad suficientes, reconstrucción desde GitHub con datos sintéticos |
| Recuperación (MATRIX-5) | Respaldo cifrado de Matrix fuera del host y restauración aislada validada antes del piloto |
| Corte | Inventario, copia lógica y delta y checks, simulación de rollback, piloto aprobado, autorización explícita |

Una prueba unitaria no acredita el despliegue. Cada evidencia debe señalar commit, entorno, fecha, resultado y límites. Si falla el aislamiento, detener la habilitación afectada. Si falta la prueba de restauración, mantener cerrado el piloto y continuar el desarrollo sintético independiente.

## Referencias

- [Contrato y arquitectura actual](architecture.md)
- [Permisos por aplicación](application-permissions.md)
- [Historial de producción](production-sync-2026-11.md)
- [Flujo de recuperación](retrieval-flow.md)
- [MCP Authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization)
- [PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
