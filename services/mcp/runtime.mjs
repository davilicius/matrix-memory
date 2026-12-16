import { makeHandler } from '../../supabase/functions/matrix-mcp/core.ts';
import { createIdentityGate } from './identity.mjs';

/** One identity lookup and one owner-bound backend per authenticated request. */
export function createSelfHostedHandler({ verifyToken, lookupIdentity, backendFactory, resource, issuer, sink, enabledOperations, profile = 'canonical' }) {
  if (!resource?.startsWith('https://') || !issuer?.startsWith('https://')) throw new Error('https_required');
  const gate = createIdentityGate(lookupIdentity);
  return makeHandler(
    (_identity, grant) => backendFactory.forOwner(grant.ownerId),
    verifyToken,
    resource,
    sink,
    gate,
    issuer,
    ['mcp'],
    enabledOperations,
    profile,
  );
}
