#!/usr/bin/env node
// Runs the fake GitHub service on localhost for the in-runner acceptance tier.
//   FAKE_GITHUB_PORT=4500 FAKE_GITHUB_CONTROL_TOKEN=... FAKE_GITHUB_SERVER_TOKEN=... node acceptance/fake-github/node-server.mjs
// Prints one JSON line with the listening origin once ready.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeGitHub } from './app.mjs';
import { MemoryStore } from './stores.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const dataset = JSON.parse(readFileSync(resolve(here, '../fixtures/github/dataset.json'), 'utf8'));

export function startFakeGitHub({ port = 0, host = '127.0.0.1', ...options } = {}) {
  const app = createFakeGitHub({ dataset, store: new MemoryStore(), ...options });
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const origin = `http://${req.headers.host ?? `${host}:${port}`}`;
      const request = new Request(new URL(req.url ?? '/', origin), {
        method: req.method, headers: req.headers,
        body: body && req.method !== 'GET' && req.method !== 'HEAD' ? body : undefined,
      });
      const response = await app.fetch(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'fake GitHub internal error', detail: String(error?.message ?? error) }));
    }
  });
  return new Promise((resolveStart, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      resolveStart({ server, origin: `http://${host}:${address.port}` });
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const required = ['FAKE_GITHUB_CONTROL_TOKEN', 'FAKE_GITHUB_SERVER_TOKEN'];
  const missing = required.filter(name => !process.env[name]);
  if (missing.length) {
    console.error(`Missing ${missing.join(', ')}`);
    process.exit(1);
  }
  const { origin } = await startFakeGitHub({
    port: Number(process.env.FAKE_GITHUB_PORT ?? 4500),
    controlToken: process.env.FAKE_GITHUB_CONTROL_TOKEN,
    serverToken: process.env.FAKE_GITHUB_SERVER_TOKEN,
    clientId: process.env.FAKE_GITHUB_CLIENT_ID,
    clientSecret: process.env.FAKE_GITHUB_CLIENT_SECRET,
    hubspotToken: process.env.FAKE_HUBSPOT_TOKEN,
  });
  console.log(JSON.stringify({ event: 'fake_github_ready', origin }));
}
