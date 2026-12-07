// Per-environment state on disk: .wrangler/acceptance/<id>/state.json (mode 0600,
// git-ignored through .wrangler/). Holds URLs and per-run tokens for the suite.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertEnvId } from './config.mjs';

export const stateRoot = root => resolve(root, '.wrangler/acceptance');
export const envDir = (root, id) => resolve(stateRoot(root), assertEnvId(id));
const currentFile = root => resolve(stateRoot(root), 'current');

export function writeState(root, id, state) {
  const dir = envDir(root, id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(resolve(dir, 'state.json'), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(currentFile(root), `${id}\n`, { mode: 0o600 });
  return resolve(dir, 'state.json');
}

export function writeEnvFile(root, id, name, content) {
  const dir = envDir(root, id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = resolve(dir, name);
  writeFileSync(path, content, { mode: 0o600 });
  return path;
}

export function readState(root, id) {
  const path = resolve(envDir(root, id), 'state.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

export function currentId(root) {
  const path = currentFile(root);
  return existsSync(path) ? readFileSync(path, 'utf8').trim() || null : null;
}

export function listStates(root) {
  if (!existsSync(stateRoot(root))) return [];
  return readdirSync(stateRoot(root), { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => { try { return readState(root, d.name); } catch { return null; } })
    .filter(Boolean);
}

export function removeState(root, id) {
  rmSync(envDir(root, id), { recursive: true, force: true });
  if (currentId(root) === id) rmSync(currentFile(root), { force: true });
}
