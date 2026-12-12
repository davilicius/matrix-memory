// Official n8n REST setup/activation, only inside the network-none disposable image.
import { randomBytes } from 'node:crypto';

const base = 'http://127.0.0.1:5678/rest';
const password = 'SyntheticA1' + randomBytes(24).toString('base64url');
const setup = await fetch(base + '/owner/setup', { method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'synthetic-owner@example.invalid', firstName: 'Synthetic',
    lastName: 'Owner', password }) });
if (!setup.ok) {
  const probes = await Promise.all(['/rest/settings', '/rest/login', '/healthz'].map(async path =>
    `${path}:${(await fetch('http://127.0.0.1:5678' + path)).status}`));
  throw new Error(`synthetic_owner_setup_http_${setup.status}; routes=${probes.join(',')}`);
}
const cookie = setup.headers.get('set-cookie')?.split(';')[0];
if (!cookie?.startsWith('n8n-auth=')) throw new Error('synthetic_owner_cookie_missing');
const headers = { cookie, 'content-type': 'application/json' };
const fetched = await fetch(base + '/workflows/matrix-dev-signed-bridge', { headers });
if (!fetched.ok) throw new Error(`imported_workflow_http_${fetched.status}`);
const payload = await fetched.json();
const workflow = payload.data ?? payload;
if (!workflow?.versionId) throw new Error('imported_workflow_version_missing');
const activated = await fetch(base + '/workflows/matrix-dev-signed-bridge/activate', {
  method: 'POST', headers,
  body: JSON.stringify({ versionId: workflow.versionId, name: 'Synthetic DEV trial' }),
});
if (!activated.ok) throw new Error(`workflow_activation_http_${activated.status}`);
process.stdout.write('N8N_SYNTHETIC_WORKFLOW_ACTIVE\n');
