# Archivos vinculados desde Matrix

Configura el destino documental con el propietario. Para OneDrive personal, identifica su unidad y carpeta. Para un sitio de equipo en SharePoint, verifica el sitio, la biblioteca, la carpeta y los permisos de la conexión. Conserva esos identificadores en la configuración privada de la instalación.

## Guardar una revisión autorizada

1. Selecciona el archivo final y resuelve su destino. Comprueba la identidad si ya existe una revisión. Conserva los permisos y usa fallo por conflicto al crear.
2. Sube el archivo con el conector Microsoft. Conserva el identificador de unidad, archivo y carpeta, nombre, tamaño y enlace devueltos.
3. Vuelve a abrir el archivo por sus identificadores. Verifica su contenido y revisión. Si se requiere fidelidad binaria, compara los bytes.
4. Guarda la referencia con `remember`. Usa una clave estable por archivo y revisión. Incluye `source.uri`, `source.storage_path` y en `metadata` los campos `provider`, `drive_id`, `item_id`, `folder_id`, `version`, `upload_verified`, `read_verified` y `verified_at` según la evidencia. Relaciona la referencia con la memoria de origen mediante su identificador comprobado.
5. Busca el documento por tema en Matrix, lee la referencia con `fetch` y abre el mismo elemento en Microsoft. Confirma la revisión a partir del contenido.

## Consultar y actualizar

Una consulta documental abre el elemento existente. Resuelve primero la unidad y el archivo por ID. Si el enlace antiguo da 403 o el buscador por nombre falla, consulta los metadatos y abre el elemento con su URL de Microsoft Graph. Una lectura fallida deja pendiente la verificación. Para una actualización autorizada, lee la revisión actual y comprueba su vigencia antes de reemplazarla. Al copiar entre unidades, registra los nuevos identificadores.

## Fallos parciales

- Si una carga incierta o una colisión puede haber creado el archivo, inspecciona el destino antes de repetirla.
- Si la carga se confirma y falla la lectura, conserva sus IDs e informa qué verificación falta.
- Si el archivo se verificó pero falla Matrix, conserva el mismo elemento y reconcilia la memoria antes de reintentar con la misma clave y contenido.
- Durante una pausa de cargas, respeta su alcance. La continuidad textual y las lecturas autorizadas pueden continuar. Una consulta de archivo por sí sola no activa cargas ni sincronización en segundo plano.
