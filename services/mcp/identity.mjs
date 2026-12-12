const roles = new Set(['reader', 'writer', 'manager']);

/** A verified token never provisions an owner or grants an application. */
export function createIdentityGate(lookup) {
  return async function authorize(identity) {
    if (!identity || typeof identity.issuer !== 'string' || typeof identity.subject !== 'string' ||
        typeof identity.clientId !== 'string' || typeof identity.sessionId !== 'string') return null;
    const row = await lookup(identity);
    if (!row || !roles.has(row.role) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.owner_id)) return null;
    return { ownerId: row.owner_id, role: row.role };
  };
}

/** Call with one short-lived, bounded PostgreSQL pool. No pool per owner. */
export function postgresIdentityLookup(sql, assumeReaderRole = false) {
  return async ({ issuer, subject, clientId, sessionId }) => {
    const lookup = async query => {
      const rows = await query`
        select p.owner_id, g.role
        from matrix_auth.principals p
        join matrix_auth.sessions s on s.principal_id = p.id
        join matrix_auth.grants g on g.owner_id = p.owner_id
        where p.issuer = ${issuer} and p.subject = ${subject}
          and p.active and s.session_id = ${sessionId} and s.active
          and (s.expires_at is null or s.expires_at > now())
          and g.client_id = ${clientId} and g.active
        limit 1`;
      return rows[0] ?? null;
    };
    if (!assumeReaderRole) return lookup(sql);
    return sql.begin(async query => {
      await query`set local role matrix_auth_reader`;
      return lookup(query);
    });
  };
}
