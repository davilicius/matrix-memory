import { makeBackendFactory } from '../../supabase/functions/matrix-mcp/db.ts';
import { createSelfHostedHandler } from './runtime.mjs';

// DEV reconstruction only. These six operations use SQL/RPCs derived from
// pinned repository sources; search and resolve_current still need semantic work.
export const repositoryProjectionOperations = Object.freeze(['status', 'list_recent', 'fetch', 'related', 'remember', 'supersede']);

export function makeRepositoryProjectionFactory(databaseUrl, connectionOptions = {}) {
  const factory = makeBackendFactory(databaseUrl, 4, 'matrix_app_runtime', 'repository_projection', connectionOptions);
  return {
    forOwner(ownerId) {
      const backend = factory.forOwner(ownerId);
      return Object.fromEntries(repositoryProjectionOperations.map(name => [name, backend[name].bind(backend)]));
    },
    close: () => factory.close(),
  };
}

export function createRepositoryProjectionHandler(options) {
  return createSelfHostedHandler({ ...options, enabledOperations: repositoryProjectionOperations });
}
