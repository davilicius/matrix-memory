# MATRIX-4 #10294: frontera n8n DEV desechable

La release oficial `n8n@2.29.10` y la imagen pública `n8nio/n8n:2.29.10`
fueron cotejadas antes del ensayo. El manifiesto del registro entregó el digest
OCI `sha256:9cb60554716a0ab11a966e79ed65171e1bbf00b6d262ba12aa119bba22eb6000`.
El runner usa ese digest, no la etiqueta mutable.

Receta desde checkout limpio del PR #12: GitHub Actions ejecuta
`bash tests/n8n-preflight-dev.sh` mediante `n8n-preflight-dev.yml`. VM103 no
tiene Docker; el script exige `GITHUB_ACTIONS=true` y `RUNNER_TEMP`. El
contenedor n8n usa `--network none`, no publica puertos y guarda configuración
y SQLite en tmpfs. El fixture `tests/fixtures/n8n-mcp-preflight.json` se importa
**inactivo**: MCP Trigger v2 con `n8nOAuth2`, permiso de ejecución requerido y
Calculator local, sin nodo de red, token, cuenta o dato real. No copia ni exporta
workflow instalado. El trap borra ambos contenedores al salir.

La corrida [48989916086](https://github.com/davilicius/matrix-memory/actions/runs/48989916086)
pasó con n8n 2.29.10, salud local, red `none`, cero puertos publicados e
importación del fixture. En otro contenedor PostgreSQL desechable, el login
`matrix_dev_app` conectó a `matrix_dev` ficticia y no pudo conectar a
`unrelated_dev`; `matrix_owner` siguió NOLOGIN. Esta prueba SQL es independiente
de n8n: no demuestra los privilegios de los roles instalados ni que una
solicitud n8n llegara a Matrix. Los intentos previos fallaron por una
aserción de puertos demasiado estrecha y luego por omitir el ID requerido del
workflow sintético; se corrigieron en el artefacto DEV antes de la corrida PASS.

La fuente de n8n 2.29.10 ofrece `n8nOAuth2` en MCP Trigger v2 y valida un token
n8n para establecer identidad del llamador. La importación inactiva no prueba
el consentimiento OAuth, la revocación, un usuario n8n ni la propagación de
esa identidad a `services/mcp/dev-es.mjs`. La candidata Matrix espera un JWT
verificable por su emisor y hace lookup de identidad y grant por solicitud.
Todavía falta un contrato probado para vincular esas identidades sin una
cabecera o credencial compartida. No se atribuye PASS a esa frontera.

## Decisión y siguiente intervención

El preflight DEV de versión, arranque, fixture soportado y separación SQL
ficticia pasó. Hito 2 permanece **NO-GO para destino real**. Para ensayarlo
harían falta una configuración sanitizada de OAuth de n8n 2.29.10 con dos
usuarios sintéticos y revocación, y un flujo/puente versionado que transmita a
Matrix una identidad criptográficamente verificable por petición. Primero
probarlo en un runner aislado con el workflow publicado sólo dentro de red de
prueba no pública: un caso focal A/B, revocación y rechazo de cruce; comprobar
por separado que el rol efectivo de la aplicación sólo conecta a Matrix. Si
para ello se necesita IdP/puerta real, ruta, cuenta o cambio de infraestructura,
se requiere autorización concreta de David para esa intervención y destino.

El retorno del preflight es la eliminación automática de contenedores y tmpfs.
Para revertir el código, revertir los commits de este preflight en la rama del
PR. No se instaló ni modificó n8n, PostgreSQL o servicio de VM103; sin merge,
piloto, cuentas reales ni MATRIX-5.
