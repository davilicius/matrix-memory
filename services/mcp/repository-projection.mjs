import { makeBackendFactory } from '../../supabase/functions/matrix-mcp/db.ts';
import { createSelfHostedHandler } from './runtime.mjs';

// The default projection is lexical. The local pinned profile reuses the
// reviewed DEV ranking path with a separate persisted destination contract.
export const repositoryProjectionOperations = Object.freeze(['status', 'list_recent', 'fetch', 'related', 'remember', 'supersede', 'search', 'resolve_current']);

export function makeRepositoryProjectionFactory(databaseUrl, connectionOptions = {}, { pinnedDevModel = false, pinnedLocalModel = false } = {}) {
  if (pinnedDevModel && pinnedLocalModel) throw new Error('only one pinned profile may be selected');
  if (pinnedDevModel && process.env.GITHUB_ACTIONS !== 'true' && process.env.MATRIX_PINNED_MODEL_VERIFIED !== 'true') throw new Error('pinned DEV projection requires disposable CI');
  if (pinnedLocalModel && process.env.MATRIX_LOCAL_PINNED_MODEL_ENABLED !== 'true') throw new Error('pinned local profile disabled');
  const profile = pinnedLocalModel ? 'repository_pinned_local' : pinnedDevModel ? 'repository_pinned_dev' : 'repository_projection';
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
