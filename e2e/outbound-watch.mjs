// Loaded into the public demo's server by the browser tests (NODE_OPTIONS=--import): writes a line to OUTBOUND_LOG
// for every network connection the server opens and every request the app's own guard blocks, so the tests can
// check that the server reached nothing outside itself. It only watches; it changes nothing.
import { subscribe } from 'node:diagnostics_channel';
import { appendFileSync } from 'node:fs';

const file = process.env.OUTBOUND_LOG;

function record(entry) {
  if (file) appendFileSync(file, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
}

if (file) {
  record({ kind: 'watching' });

  // Every client socket (http, https, fetch, database drivers): the host it looked up and the address it reached.
  subscribe('net.client.socket', ({ socket }) => {
    socket.once('lookup', (_error, address, _family, host) => {
      record({ kind: 'lookup', host, address });
    });
    socket.once('connect', () => {
      record({ kind: 'connect', address: socket.remoteAddress, port: socket.remotePort });
    });
  });

  // fetch() before it opens a socket.
  subscribe('undici:request:create', ({ request }) => {
    record({ kind: 'fetch', origin: String(request.origin) });
  });

  // Requests the public demo's guard refused (app/services/outbound-guard.server.ts) never open a socket.
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk, ...rest) => {
    if (String(chunk).includes('[demo] blocked')) record({ kind: 'blocked', line: String(chunk).trim() });
    return write(chunk, ...rest);
  };
}
