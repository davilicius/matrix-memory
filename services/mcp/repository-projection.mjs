import { makeBackendFactory } from '../../supabase/functions/matrix-mcp/db.ts';
import { createSelfHostedHandler } from './runtime.mjs';

// DEV reconstruction only. Search and resolve_current are lexical projections
// with explicit degradation; this does not assert hybrid/model equivalence.
export const repositoryProjectionOperations = Object.freeze(['status', 'list_recent', 'fetch', 'related', 'remember', 'supersede', 'search', 'resolve_current']);

export function makeRepositoryProjectionFactory(databaseUrl, connectionOptions = {}, { pinnedDevModel = false } = {}) {
  if (pinnedDevModel && process.env.GITHUB_ACTIONS !== 'true' && process.env.MATRIX_PINNED_MODEL_VERIFIED !== 'true') throw new Error('pinned DEV projection requires disposable CI');
  const profile = pinnedDevModel ? 'repository_pinned_dev' : 'repository_projection';
  const factory = makeBackendFactory(databaseUrl, 4, 'matrix_app_runtime', profile, connectionOptions);
  return {
    forOwner(ownerId) {
      const backend = factory.forOwner(ownerId);
      return Object.fromEntries(repositoryProjectionOperations.map(name => [name, backend[name].bind(backend)]));
    },
    close: () => factory.close(),
  };
}

export function createRepositoryProjectionHandler(options) {
  if (options.pinnedDevModel && process.env.GITHUB_ACTIONS !== 'true' && process.env.MATRIX_PINNED_MODEL_VERIFIED !== 'true') throw new Error('pinned DEV handler requires disposable CI');
  return createSelfHostedHandler({ ...options, enabledOperations: repositoryProjectionOperations,
    profile: options.pinnedDevModel ? 'repository_pinned_dev' : 'repository_projection' });
}
