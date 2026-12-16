# Matrix Memory 1.2 + MCP OAuth

MCP **1.8.0** añade [coincidencias ortográficas en español](docs/spanish-spelling.md) separadas de la búsqueda habitual y conserva la [evidencia reciente del proyecto](docs/current-topic-context.md). Mantiene [permisos por aplicación](docs/application-permissions.md), OAuth, [telemetría](docs/operation-telemetry.md) y [sustituciones atómicas](docs/atomic-supersession.md). El esquema de memoria continúa en 1.2; esta versión no añade migraciones ni modelos.

**Perfil autohospedado multiusuario en desarrollo.** Consultar la [arquitectura](docs/self-hosted-multiuser.md) y la [guía de reconstrucción y recuperación](docs/self-hosted-recovery-gate.md). MATRIX-4 usa datos sintéticos y se reconstruye desde GitHub sin respaldos. La prueba de restauración corresponde a MATRIX-5, antes de usar datos reales.

Etapa en español aceptada y cerrada: [alcance y pruebas de 1.8.0](docs/release-1.8.0.md). La recuperación utiliza [RRF ponderado; existencia y uso de HNSW](docs/retrieval-flow.md). E5 y consultas entre idiomas quedan para una ampliación posterior.

Actualización del 12 de noviembre de 2026: se incorpora el MCP de producción (adaptación portátil **1.1.1**) y el historial real de **16 migraciones**. El perfil educativo anterior se conserva en `profiles/study/`. Consulta [sincronización y requisitos de producción](docs/production-sync-2026-11.md) antes de conectar el despliegue automático.

Modelo educativo de memoria semántica de largo plazo para agentes de inteligencia artificial, construido con PostgreSQL, Supabase y `pgvector`.

Matrix no guarda una conversación completa como un bloque. Convierte la información en recuerdos atómicos con procedencia, tiempo, entidades, relaciones y un estado epistémico explícito. Después combina búsqueda de texto, similitud vectorial y contexto asociativo para recuperar lo relevante.

> Este repositorio contiene exclusivamente arquitectura, migraciones, funciones y datos sintéticos. No incluye recuerdos personales, identificadores reales, URLs de proyectos, claves ni credenciales.

## Pregunta de estudio

Si un agente puede conservar experiencias, decisiones, fuentes y relaciones a lo largo del tiempo, ¿estamos construyendo una base de conocimiento o una representación parcial de la identidad de una persona?

## Qué se aprende

- Modelar recuerdos como datos verificables y no como texto sin estructura.
- Diferenciar hechos, reportes, inferencias, decisiones e hipótesis.
- Evitar duplicados mediante una clave idempotente `event_key`.
- Preservar la procedencia de cada recuerdo.
- Proteger los datos de cada usuario con Row Level Security (RLS).
- Generar embeddings de forma asíncrona con colas y Edge Functions.
- Combinar texto completo y vectores en una recuperación híbrida.
- Expandir recuerdos relacionados mediante un grafo limitado.
- Registrar qué recuerdos fueron recuperados y cuántas veces.

El [ejemplo de skill para agentes](skill/matrix-memory.example/SKILL.md) usa las herramientas de MCP 1.8.0 según los permisos de la aplicación. Incluye el [procedimiento para archivos en OneDrive y SharePoint](skill/matrix-memory.example/references/files.md).

## Arquitectura general

```mermaid
flowchart TD
    A["Agente o aplicación"] --> W["matrix_remember"]
    W --> M["Memorias y procedencia"]
    M --> Q["Cola de embeddings"]
    Q --> E["Edge Function gte-small"]
    E --> M
    A --> S["matrix_semantic_recall"]
    S --> R["Recuperación híbrida"]
    R --> A
```

## Contrato 1.2

| Operación | RPC | Propósito |
| --- | --- | --- |
| Escribir | `matrix_remember(jsonb)` | Guardar una memoria con procedencia e idempotencia |
| Recuperar sin embedding automático | `matrix_recall(jsonb)` | Combinar texto, vector opcional y asociaciones |
| Recuperar semánticamente | `matrix_semantic_recall(jsonb)` | Encolar o reutilizar el embedding de una consulta |
| Consultar el contrato | `matrix_schema_info()` | Descubrir versión, tipos y funciones disponibles |

Los embeddings usan `Supabase/gte-small` con 384 dimensiones. La escritura y recuperación ordinarias respetan la identidad autenticada y las políticas RLS.

## Ruta rápida de estudio

1. Lee [Guía de estudio](docs/study-guide.md).
2. Revisa [Modelo de memoria](docs/memory-model.md).
3. Recorre la [Arquitectura](docs/architecture.md).
4. Aplica las migraciones del perfil `profiles/study/` en orden: base `0001`, contrato `0002` y correcciones posteriores. Las migraciones de la raíz pertenecen al historial de la instalación existente.
5. Carga el `seed.sql` con un usuario de prueba.
6. Ejecuta [Laboratorio SQL](examples/learning-lab.sql).
7. Revisa [Despliegue de embeddings](docs/deployment.md) si quieres activar la parte semántica.

## Instalación resumida

Requisitos:

- Un proyecto de Supabase destinado a pruebas.
- Supabase CLI; la regresión educativa está fijada a 2.121.0.
- Un usuario de prueba creado mediante Supabase Auth.

```bash
supabase --workdir profiles/study link --project-ref TU_PROJECT_REF
supabase --workdir profiles/study db push
supabase functions deploy memory-write --project-ref TU_PROJECT_REF
supabase functions deploy memory-recall --project-ref TU_PROJECT_REF
supabase functions deploy matrix-embedding-worker --project-ref TU_PROJECT_REF
supabase functions deploy matrix-query-embedding-worker --project-ref TU_PROJECT_REF
```

Antes de activar los workers, configura los secretos y el cron siguiendo [deployment.md](docs/deployment.md). Nunca uses un proyecto con datos reales para los ejercicios.

## Estructura

```text
docs/                         teoría, arquitectura y despliegue
examples/                     recuerdos y ejercicios sintéticos
skill/matrix-memory.example/  ejemplo de integración con un agente
supabase/functions/           API, workers y servidor MCP OAuth
supabase/migrations/          las 16 migraciones de la instalación existente
profiles/study/               instalación educativa con el historial anterior
supabase/snippets/            activación manual y consciente
tests/                        contrato y controles básicos
```

## Seguridad

- Todas las tablas expuestas tienen RLS.
- Los RPC públicos operan como `security invoker`.
- Las funciones privilegiadas viven en el esquema `private` y no son ejecutables por usuarios normales.
- Los workers sin verificación JWT exigen un secreto específico en `x-matrix-worker-secret`.
- Ninguna clave `service_role`, conexión de base de datos o secreto de Vault debe entrar en Git.

Consulta [security.md](docs/security.md) antes de adaptar el proyecto a información real.

## Roadmap y casos de estudio

La etapa MCP 1.8.0 está cerrada. Las cuatro propuestas históricas de recuperación se retiraron de las prioridades activas y se conservan como [casos de estudio](docs/study-cases-retrieval.md). No hay una nueva etapa de implementación comprometida para esos puntos; consulta el [estado del roadmap](ROADMAP.md).

## Estado

Contrato **Matrix 1.2** con código de producción sanitizado, MCP OAuth y un perfil educativo separado. Publicar el repositorio no activa la integración ni modifica Supabase. El alcance cerrado y las propuestas sin prioridad activa se distinguen en [ROADMAP.md](ROADMAP.md).

## Referencias

- [Supabase AI & Vectors](https://supabase.com/docs/guides/ai)
- [Automatic embeddings](https://supabase.com/docs/guides/ai/automatic-embeddings)
- [Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security)
- [Edge Function configuration](https://supabase.com/docs/guides/functions/function-configuration)

## Licencia

MIT. Puedes estudiar, modificar y reutilizar el modelo citando el repositorio.
