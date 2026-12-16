# MATRIX-4 hito 1: proceso es ejecutable en DEV desechable

La candidata de este hito es `services/mcp/dev-es.mjs`. Sólo arranca con
`GITHUB_ACTIONS=true`, `RUNNER_TEMP`, un socket `matrix4-gte-socket.*` dentro
de ese directorio y el contenedor desechable `matrix4-gte-*`. Escucha sólo en
un socket Unix privado. No cambia el servidor instalado ni abre TCP.

## Receta desde GitHub y retorno

Desde un checkout limpio del HEAD del PR #12 en un runner GitHub Actions:

```sh
npm ci --no-audit --no-fund
bash tests/gte-small-dev-ci.sh
```

El workflow `gte-small-dev.yml` ejecuta esa receta. El script crea un
PostgreSQL 16 con pgvector 0.8.7 fijado por digest, sin red y con almacenamiento
temporal; aplica únicamente el SQL versionado, crea roles de laboratorio y
descarga el modelo ONNX público por revisión y hashes fijados. El proceso MCP
es se inicia, detiene y reinicia en `tests/dev-es-executable.test.mjs`. Ese test
ejecuta el worker acotado con `--max-jobs 4`; el worker sigue deshabilitado por
defecto fuera de esa invocación. Al terminar, el trap detiene el contenedor y
borra sockets y archivos temporales, incluso si falla una aserción.

El test usa un IdP JWKS y borde HTTPS sintéticos mediante sockets Unix privados.
Firma tokens de dos identidades ficticias separadas, crea una memoria por
identidad y comprueba respuesta léxica mientras la cola espera. Tras el worker,
comprueba `search` y `resolve_current` híbridos, aislamiento A/B, estado de
cola, salud y `matrix_owner` sin LOGIN. Detiene la candidata, arranca el perfil
léxico anterior en el mismo laboratorio y vuelve a arrancar es. La frase nueva
"vehículo de pedales estropeado" busca una nota ficticia sobre una bicicleta
rota; los resultados son una muestra acotada, no una medida de calidad general.

Para volver al artefacto anterior en el laboratorio, detener el proceso es y
arrancar `MATRIX4_DEV_ARTIFACT=previous_lexical`; el test demuestra ese retorno
sin tocar datos instalados. Para revertir el cambio de código, revertir el
commit que introduce esta guía y el entrypoint en la rama del PR. No hay
despliegue que retirar de VM103.

## Límites y compuertas

La puerta TLS del test es sintética, no n8n. Falta una imagen n8n desechable
fijada y una configuración sanitizada aprobada que reproduzca el handshake
MCP, el mapeo OAuth/IdP, la audiencia y la revocación hacia el socket privado.
Con esos artefactos, el siguiente ensayo aislado debe usar identidades
sintéticas y comprobar además que sus roles no pueden conectar a otras bases.
No se infiere esa propiedad para roles instalados a partir de este runner.

Hito 1 puede aprobarse sólo como DEV sintético ejecutable cuando el workflow
del commit pase. Hito 2 requiere autorización de infraestructura específica,
IdP real aprobado y puerta n8n/roles Matrix limitados verificados en destino
aislado. Hito 3 requiere GO explícito de David para MATRIX-5, respaldo cifrado
fuera del host sólo de Matrix y restore aislado antes de datos reales. Sin
merge, corte, piloto ni alta real por este hito.
