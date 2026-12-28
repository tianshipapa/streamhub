export function onRequest() {
  return new Response(JSON.stringify({ ok: true, service: 'streamhub-host-proxy', version: 1 }), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store'
    },
  });
}
