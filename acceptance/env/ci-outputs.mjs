#!/usr/bin/env node
// Reads `acc:up` output (which may include build logs on stdout) and prints the
// GitHub Actions step outputs the acceptance workflow needs:
//   state=<path to state.json>
//   worker=<app Worker name>          (cloud tier only)
// Never prints secrets: the state file holds them, so only its path and the
// Worker name are read out.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function readyEvent(output) {
  for (const line of output.split('\n').reverse()) {
    if (!line.trim().startsWith('{')) continue;
    try {
      const event = JSON.parse(line);
      if (event.event === 'acceptance_ready' && typeof event.state === 'string') return event;
    } catch { /* not our line */ }
  }
  throw new Error('acc:up output has no acceptance_ready event');
}

export function ciOutputs(output, readFile = path => readFileSync(path, 'utf8')) {
  const event = readyEvent(output);
  const lines = [`state=${event.state}`];
  const state = JSON.parse(readFile(event.state));
  const worker = state.resources?.worker;
  if (worker) {
    if (!/^oasis-acc-[a-z0-9-]+$/.test(worker)) throw new Error(`unexpected worker name ${worker}`);
    lines.push(`worker=${worker}`);
  }
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(ciOutputs(readFileSync(process.argv[2], 'utf8')));
}
