import { createHash } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const tokenHash = token => createHash('sha256').update(token).digest();

// The only source of owner identity is a server-side, revocable credential row.
export function credentialLookup(sql) {
  return async token => {
    if (typeof token !== 'string' || !/^mx4_[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const rows = await sql.begin(async q => {
      await q`set local role matrix_auth_reader`;
      return q`select c.owner_id from matrix_auth.backend_credentials c
        join matrix_auth.principals p on p.owner_id = c.owner_id
        where c.token_sha256 = ${tokenHash(token)} and c.active
          and c.revoked_at is null and p.active
          and (c.expires_at is null or c.expires_at > now())`;
    });
    return rows.length === 1 && uuid.test(rows[0].owner_id) ? rows[0].owner_id : null;
  };
}

export function rejectOwnerInput(value) {
  if (Array.isArray(value)) return value.some(rejectOwnerInput);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, child]) =>
    /^(owner_?id|owner|email|authorization|matrix\.owner)$/i.test(key) || rejectOwnerInput(child));
}
