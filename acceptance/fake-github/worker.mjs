// Cloudflare Worker entry for the fake GitHub service (cloud acceptance tier).
// All requests go to a single Durable Object so state is consistent and writes
// do not consume Workers KV's daily write quota.
import { DurableObject } from 'cloudflare:workers';
import dataset from '../fixtures/github/dataset.json';
import { createFakeGitHub } from './app.mjs';
import { ChunkedStorageStore } from './stores.mjs';

export class FakeGitHubState extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.app = createFakeGitHub({
      dataset,
      store: new ChunkedStorageStore(ctx.storage),
      controlToken: env.FAKE_GITHUB_CONTROL_TOKEN,
      serverToken: env.FAKE_GITHUB_SERVER_TOKEN,
      clientId: env.FAKE_GITHUB_CLIENT_ID,
      clientSecret: env.FAKE_GITHUB_CLIENT_SECRET,
      hubspotToken: env.FAKE_HUBSPOT_TOKEN,
    });
  }

  fetch(request) {
    return this.app.fetch(request);
  }
}

export default {
  fetch(request, env) {
    return env.FAKE_GITHUB_STATE.get(env.FAKE_GITHUB_STATE.idFromName('singleton')).fetch(request);
  },
};
