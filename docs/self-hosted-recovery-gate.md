# Recovery gate for the self-hosted candidate

This is a procedure for a future approved window. It does not authorize a
backup, restore, service change, real account, migration or cutover. Keep
inventory paths, host names, credentials and backup identifiers in private
operational evidence, outside this public repository.

## Read-only accreditation before any shared-service change

1. Record the current status and activity of the existing automation service
   and PostgreSQL without reading application rows or secrets. Identify any
   active critical job and the available CPU, RAM, disk and I/O budget.
2. Inspect the existing backup catalog, its most recent successful run, the
   archive identity, size, verification result and retention. A checksum or
   archive format check proves transport integrity; it does not prove a
   consistent PostgreSQL restore. An older image cannot be presented as a
   current pre-change point.
3. Confirm that a consistent logical database backup and a configuration
   recovery copy cover the exact resources that would be changed. Keep copies
   encrypted outside the candidate host and verify that the decryption key is
   available to the recovery operator. Handle any application export privately.
4. Obtain evidence of an isolated restore: exact input archive, command and
   version, successful completion with errors fatal, schema and role checks,
   integrity checks, elapsed time and measured recovery point. The isolated
   target must not connect to the live application or external routes. A
   listing of archive contents or an untested restore plan is insufficient.
5. Compare recovery time and point with the approved limits. If either is
   unknown, or a critical job is active, hold the shared-service step.

## Minimal future execution path

Schedule a low-activity window and a bounded, consistent PostgreSQL dump of
the affected database using an existing authorized identity. Transfer it
directly to approved encrypted off-host storage; never place plaintext in a
public repository or service log. Restore into a disposable, network-isolated
PostgreSQL instance with matching major version and extensions, run
`pg_restore --exit-on-error`, and verify schema, constraints, role boundaries
and application health using permitted metadata or synthetic probes. If a
workflow route is to change, preserve and verify its prior version through the
supported API before publishing, and prepare a change limited to that route.
Record start and finish times and the exact rollback decision point. Do not
restart the shared PostgreSQL service or alter existing database roles.

A hypervisor image backup can complement this path. Its integrity check and
guest freeze/thaw evidence must be reviewed separately, and its restore must
be proven on an isolated destination. If creating a new image invokes the
guest agent, it requires the explicit authorization applicable to that
intervention and destination. A full image restore must never be tested over
the live VM.

## Missing prerequisites

The operator needs a current, verified recovery copy, suitable encrypted
off-host storage, a disposable isolated restore target with capacity, the
necessary authorized backup/restore identities, and a window with no critical
jobs. Approval for a new hypervisor backup, a guest-agent-assisted snapshot,
or processing real application data on a restore target must be established
separately if the existing scope does not cover it. Until these are evidenced,
the database and service gate stays closed.
