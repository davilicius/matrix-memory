// A transport inside the isolated n8n container; no OAuth or signing key here.
let input = '';
for await (const chunk of process.stdin) input += chunk;
const { proof, body } = JSON.parse(input);
const response = await fetch('http://127.0.0.1:5678/webhook/matrix-dev-signed-bridge', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-matrix-proof': proof }, body,
});
process.stdout.write(JSON.stringify({ status: response.status,
  path: response.headers.get('x-matrix-n8n-executed'), body: await response.text() }));
