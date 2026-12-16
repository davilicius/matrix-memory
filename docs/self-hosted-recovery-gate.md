# Matrix autohospedado · Reconstrucción y recuperación

**MATRIX-4 puede avanzar sin respaldos mientras el entorno sea aislado, reproducible y use exclusivamente datos sintéticos.** Antes de incorporar información real, MATRIX-5 exige probar la recuperación de Matrix. Una imagen de la máquina virtual queda fuera de ambas etapas.

| Situación | Cómo continuar | Evidencia para la revisión |
|---|---|---|
| MATRIX-4 · Desarrollo aislado | Reconstruir desde GitHub en un destino desechable. No solicitar dumps, snapshots, copias del clúster, imágenes de VM ni espacio NFS. | Commit, versiones, migraciones aplicadas y resultados con dos identidades sintéticas. |
| Cambio propuesto a un servicio existente | Separar el paso y documentar su impacto. Continuar el trabajo independiente. | Alcance aprobado y mecanismo de reversión específico para el componente afectado. |
| MATRIX-5 · Antes del primer dato real | Probar un respaldo cifrado de Matrix y su restauración aislada con datos sintéticos. | Integridad, aislamiento, tiempos de recuperación y aprobación explícita del responsable del piloto. |

## MATRIX-4 · Cómo demostrar que el entorno se puede reconstruir

1. Identificar el commit del candidato y registrar las versiones de PostgreSQL, extensiones, Node y Python. Versionar el esquema inicial, migraciones ordenadas, código, dependencias fijadas, datos de prueba y definiciones de workflows nuevos sin credenciales. Indicar los pasos que todavía falten.
2. Usar una instancia de prueba vacía y desechable. Conservar la base ya instalada. No borrar, restaurar encima ni recrear recursos existentes. No importar recuerdos ni credenciales de producción.
3. Aplicar el esquema canónico antes de las migraciones de identidad y de seguridad por fila (RLS). Verificar objetos, restricciones y permisos efectivos. Mantener al propietario sin inicio de sesión y separar los roles de aplicación. Comprobar que estos no puedan conectarse a bases ajenas, incluso por permisos heredados de `PUBLIC`. Si falla el aislamiento, detener la habilitación de esos accesos sin modificar permisos ajenos.
4. Ejecutar las pruebas del [adaptador MCP](../services/mcp/README.md). Con dos identidades sintéticas, verificar las ocho herramientas, acceso cruzado denegado, idempotencia, revocación y reutilización de conexiones. Comprobar también la cola y el worker. Distinguir la evidencia de PGlite de las pruebas sobre PostgreSQL real.
5. Repetir la instalación desde el mismo commit en un destino limpio y comparar esquema y resultados. Registrar diferencias, pruebas pendientes y la forma de regresar a la versión anterior. Si falta un artefacto, completar su versionado antes de declarar reproducible el candidato.

La reconstrucción se limita al entorno desechable. Mantener intactos el origen Supabase, las bases y los permisos preexistentes, los workflows activos y los servicios compartidos. Si se detectan datos reales, suspender su uso y revisar el alcance antes de continuar.

## MATRIX-5 · Prueba previa al piloto

- Delimitar la base de Matrix y la configuración necesaria para recuperarla. Acordar la pérdida máxima admisible de datos (RPO) y el tiempo máximo de recuperación (RTO).
- Generar una copia lógica consistente de Matrix con datos sintéticos, cifrarla y guardarla fuera del host. Verificar que el operador autorizado pueda descifrarla. Mantener las claves fuera del repositorio y de los registros.
- Restaurar en un destino aislado, sin conexión con aplicaciones activas ni rutas externas, con versiones compatibles de PostgreSQL y extensiones. Para archivos de formato compatible, usar `pg_restore --exit-on-error`. Verificar restricciones, conteos, permisos, aislamiento entre cuentas y funcionamiento de la aplicación.
- Comparar los tiempos y el punto recuperado con los objetivos acordados. Una suma de verificación por sí sola no demuestra que se pueda restaurar. Si falla la prueba, posponer el piloto. Conservar el origen y exigir autorización expresa antes de usar datos reales, migrar cuentas o cambiar rutas.

## Evidencia para el DOT

Registrar en el ticket privado la etapa, commit, entorno, fecha, comandos sin secretos, resultados, límites y siguiente paso. El DOT revisa la evidencia de la etapa correspondiente. En MATRIX-4, registrar la restauración como «corresponde a MATRIX-5». No publicar topología, rutas privadas, credenciales, identificadores de respaldos ni datos de usuarios.

Véanse también la [especificación multiusuario](self-hosted-multiuser.md) y la [hoja de ruta](../ROADMAP.md).
