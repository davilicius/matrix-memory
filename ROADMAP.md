# Estado del roadmap

La etapa **MCP 1.8.0 está aceptada y cerrada**. Su alcance y pruebas están en [el cierre de versión](docs/release-1.8.0.md).

## Perfil autohospedado multiusuario en desarrollo

[Especificación de arquitectura, migración y aceptación](docs/self-hosted-multiuser.md). El adaptador MCP ya tiene pruebas sintéticas. Quedan pendientes la instalación reproducible y la validación operativa completa. La versión 1.8.0 permanece operativa sin cambios.

- **MATRIX-4**. Reconstruir el candidato desde GitHub con datos sintéticos, sin respaldos de la base nueva, el clúster ni la VM.
- **MATRIX-5**. Validar la recuperación de Matrix antes del primer dato real y obtener aprobación para el piloto.

Consultar la [guía de reconstrucción y recuperación](docs/self-hosted-recovery-gate.md).

## Prioridades activas

No se establece una nueva etapa de implementación con las cuatro propuestas de agosto. La priorización registrada el 13 de noviembre de 2026 queda retirada tras su reevaluación frente al sistema actual.

Filtros y exclusiones, ajustes de ranking, recuerdos autocontenidos y convenciones de claves se conservan únicamente como [casos de estudio](docs/study-cases-retrieval.md), sin prioridad activa ni ejecución comprometida. No se consideran implementados por este cambio documental. Sólo tendría sentido retomar alguno ante una necesidad concreta y pruebas de que la versión actual no la resuelve suficientemente.

E5 y consultas entre idiomas continúan aplazados. El índice HNSW existe; evaluar su aprovechamiento tampoco constituye una nueva prioridad activa.
