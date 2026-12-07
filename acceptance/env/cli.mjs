#!/usr/bin/env node
// Acceptance environment lifecycle.
//
//   npm run acc:up                       local tier, detached; prints the state file path
//   npm run acc:up -- --foreground       local tier in this terminal (Ctrl+C stops it)
//   npm run acc:up -- --tier=cloud --label=pr170
//   npm run acc:down [-- --id=<id>]      stop/destroy the current (or named) environment
//   npm run acc:rebuild [-- --tier=...]  down, then up
//   npm run acc:janitor [-- --max-age-hours=6 --dry-run]
//   npm run acc:status
//
// Cloud commands need CLOUDFLARE_API_TOKEN (the dedicated acceptance token) and
// CLOUDFLARE_ACCOUNT_ID. They only ever touch resources named oasis-acc-*.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, openSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { makeEnvId } from './config.mjs';
import { currentId, envDir, listStates, readState, removeState, stateRoot } from './state.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const self = fileURLToPath(import.meta.url);
const log = message => console.error(`[acceptance] ${message}`);

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    tier: { type: 'string', default: 'local' },
    label: { type: 'string' },
    id: { type: 'string' },
    port: { type: 'string' },
    'github-port': { type: 'string' },
    foreground: { type: 'boolean', default: false },
    'no-build': { type: 'boolean', default: false },
    'no-seed': { type: 'boolean', default: false },
    'max-age-hours': { type: 'string', default: '6' },
    'dry-run': { type: 'boolean', default: false },
    'timeout-seconds': { type: 'string', default: '120' },
  },
});
const command = positionals[0];

function build() {
  if (values['no-build']) return;
  log('building (npm run build)');
  const result = spawnSync('npm', ['run', 'build'], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
  if (result.status !== 0) throw new Error('npm run build failed');
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function upLocalForeground(id) {
  const { startLocal } = await import('./local.mjs');
  const env = await startLocal({
    root, id, log,
    port: values.port ? Number(values.port) : undefined,
    githubPort: values['github-port'] ? Number(values['github-port']) : 0,
    seed: !values['no-seed'],
  });
  log(`ready: ${env.state.base_url} (fake GitHub ${env.state.github_url})`);
  console.log(JSON.stringify({ event: 'acceptance_ready', id, tier: 'local', state: env.statePath, base_url: env.state.base_url }));
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    log('stopping');
    await env.stop();
    removeState(root, id);
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

/** Start the local tier as a background process and wait until it is ready. */
async function upLocalDetached(id) {
  const dir = envDir(root, id);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const logPath = resolve(dir, 'server.log');
  const out = openSync(logPath, 'a');
  const args = [self, 'up', '--tier=local', '--foreground', '--no-build', `--id=${id}`];
  if (values.port) args.push(`--port=${values.port}`);
  if (values['github-port']) args.push(`--github-port=${values['github-port']}`);
  if (values['no-seed']) args.push('--no-seed');
  const child = spawn(process.execPath, args, { cwd: root, detached: true, stdio: ['ignore', out, out] });
  child.unref();
  const deadline = Date.now() + Number(values['timeout-seconds']) * 1000;
  while (Date.now() < deadline) {
    const state = readState(root, id);
    if (state?.status === 'ready' && state.pid === child.pid) {
      log(`ready: ${state.base_url} (pid ${child.pid}, log ${logPath})`);
      console.log(JSON.stringify({ event: 'acceptance_ready', id, tier: 'local', state: resolve(dir, 'state.json'), base_url: state.base_url }));
      return;
    }
    if (child.exitCode !== null || !alive(child.pid)) break;
    await new Promise(done => setTimeout(done, 250));
  }
  try { process.kill(child.pid, 'SIGTERM'); } catch { /* already gone */ }
  const tail = existsSync(logPath) ? readFileSync(logPath, 'utf8').slice(-4000) : '';
  removeState(root, id);
  throw new Error(`local acceptance environment did not start\n${tail}`);
}

async function up() {
  const tier = values.tier;
  if (!['local', 'cloud'].includes(tier)) throw new Error(`unknown tier ${tier}`);
  // An explicit --id is only accepted from the detached launcher, which made it with makeEnvId.
  const id = values.id && values.foreground ? values.id : makeEnvId(values.label ?? (tier === 'local' ? 'local' : 'cloud'));
  if (tier === 'local') {
    if (values.foreground) {
      if (!values.id) build();
      return upLocalForeground(id);
    }
    build();
    return upLocalDetached(id);
  }
  build();
  const { upCloud } = await import('./cloud.mjs');
  const { state, statePath } = await upCloud({ root, id, seed: !values['no-seed'], log });
  log(`ready: ${state.base_url}`);
  console.log(JSON.stringify({ event: 'acceptance_ready', id, tier: 'cloud', state: statePath, base_url: state.base_url }));
}

async function down() {
  const id = values.id ?? currentId(root);
  if (!id) { log('no acceptance environment recorded; nothing to do'); return; }
  const state = readState(root, id);
  const tier = state?.tier ?? values.tier;
  if (tier === 'local') {
    if (state?.pid && alive(state.pid)) {
      process.kill(state.pid, 'SIGTERM');
      for (let i = 0; i < 40 && alive(state.pid); i += 1) await new Promise(done => setTimeout(done, 250));
      if (alive(state.pid)) process.kill(state.pid, 'SIGKILL');
    }
    removeState(root, id);
    log(`local environment ${id} stopped`);
    return;
  }
  const { downCloud } = await import('./cloud.mjs');
  const deleted = await downCloud({ root, id, log, dryRun: values['dry-run'] });
  log(`cloud environment ${id}: ${deleted.length} resource(s) ${values['dry-run'] ? 'would be ' : ''}deleted`);
}

async function janitor() {
  const { janitor: run } = await import('./cloud.mjs');
  const stale = await run({ root, maxAgeHours: Number(values['max-age-hours']), log, dryRun: values['dry-run'] });
  log(`${stale.length} stale acceptance resource(s) ${values['dry-run'] ? 'found' : 'deleted'}`);
  // Local leftovers: state files whose process has gone.
  for (const state of listStates(root)) {
    if (state.tier === 'local' && !(state.pid && alive(state.pid))) removeState(root, state.id);
  }
}

function status() {
  const states = listStates(root).map(s => ({
    id: s.id, tier: s.tier, status: s.status, base_url: s.base_url,
    running: s.tier === 'local' ? Boolean(s.pid && alive(s.pid)) : undefined,
    current: s.id === currentId(root),
  }));
  console.log(JSON.stringify({ state_dir: stateRoot(root), environments: states }, null, 2));
}

try {
  switch (command) {
    case 'up': await up(); break;
    case 'down': await down(); break;
    case 'rebuild': await down(); await up(); break;
    case 'janitor': await janitor(); break;
    case 'status': status(); break;
    default:
      console.error('usage: cli.mjs <up|down|rebuild|janitor|status> [--tier=local|cloud] [--label=...] [--id=...]');
      process.exit(2);
  }
} catch (error) {
  log(error.stack ?? String(error));
  process.exit(1);
}
