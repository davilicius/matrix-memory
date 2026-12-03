---
name: matrix-memory
description: Save and recall sourced memories through Matrix MCP, check current decisions and retrieve linked documents from their provider.
---

# Matrix Memory

Read [the contract](references/schema.md) before the first operation. Discover the tools exposed by the connected application. Use its authorized Matrix identity and the published argument schemas.

## Recall

Use `search` for historical or topical questions and `resolve_current` for current decisions. Inspect dates, sources, full or partial replacements, conflicts and recent topic candidates. Review spelling candidates separately. Use `fetch` on an observed ID and follow content offsets. Use `related` to follow a specific association, or `list_recent` to page by creation time. The server reports its retrieval mode and manages its own semantic wait and fallback.

## Save and correct

Split independent facts, keep their provenance, and exclude secrets. Call `remember` with a stable event key and a source object. Confirm a new save from `created`, or an idempotent retry from `existing` with `same_content: true`. For a mismatch, inspect the stored memory. An existing key cannot overwrite different content.

For an authorized correction, fetch the exact target, copy its complete `updated_at` into `expected_updated_at`, and use `supersede` with the target ID, reason, scope and replacement. Choose `partial` for a change to one part of a note and `full` when the whole note is superseded. Review stale-target conflicts before proceeding. Retry an uncertain result only with the identical request and event key. A matching retry returns `same_operation: true`.

Use `status` to diagnose a connection or permission issue. Preserve incomplete work if a required tool is unavailable.

## Linked documents

Follow [the file protocol](references/files.md) for authorized uploads, document retrieval and partial failures. Use the application's configured repository and permissions.
