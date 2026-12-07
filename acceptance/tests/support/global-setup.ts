// Points the suite at an acceptance environment. With ACC_STATE set, it uses
// that environment (local or cloud) as is. Otherwise it starts a local-tier
// environment in this process and returns a teardown that stops it.
// Workers inherit ACC_STATE from here.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export default async function globalSetup() {
  if (process.env.ACC_STATE) {
    const state = JSON.parse(readFileSync(process.env.ACC_STATE, 'utf8'));
    if (state.status !== 'ready') throw new Error(`acceptance environment ${state.id} is not ready (${state.status})`);
    console.log(`[acceptance] using ${state.tier} environment ${state.id} at ${state.base_url}`);
    return undefined;
  }
  for (const required of ['dist-worker/index.js', 'dist/index.html']) {
    if (!existsSync(resolve(root, required))) throw new Error(`${required} is missing: run npm run build, or set ACC_STATE.`);
  }
  // @ts-expect-error -- plain ESM module without type declarations
  const { startLocal } = await import('../../env/local.mjs');
  // @ts-expect-error -- plain ESM module without type declarations
  const { makeEnvId } = await import('../../env/config.mjs');
  // @ts-expect-error -- plain ESM module without type declarations
  const { removeState } = await import('../../env/state.mjs');
  const id = makeEnvId('playwright');
  const env = await startLocal({ root, id, log: (m: string) => console.log(`[acceptance] ${m}`) });
  process.env.ACC_STATE = env.statePath;
  console.log(`[acceptance] started local environment ${id} at ${env.state.base_url}`);
  return async () => {
    await env.stop();
    if (!process.env.ACC_KEEP_STATE) removeState(root, id);
  };
}
