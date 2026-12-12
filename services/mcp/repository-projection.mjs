import { makeBackendFactory } from '../../supabase/functions/matrix-mcp/db.ts';
import { createSelfHostedHandler } from './runtime.mjs';

// DEV reconstruction only. Search and resolve_current are lexical projections
// with explicit degradation; this does not assert hybrid/model equivalence.
export const repositoryProjectionOperations = Object.freeze(['status', 'list_recent', 'fetch', 'related', 'remember', 'supersede', 'search', 'resolve_current']);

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
  return createSelfHostedHandler({ ...options, enabledOperations: repositoryProjectionOperations, profile: 'repository_projection' });
}
