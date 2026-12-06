/** State stores for the fake GitHub service. */

/** In-process state for the Node server and tests. */
export class MemoryStore {
  #state = null;
  async load() { return this.#state ? structuredClone(this.#state) : null; }
  async save(state) { this.#state = structuredClone(state); }
}

const CHUNK_CHARS = 100_000; // Durable Object storage values are capped at 128 KiB.

/**
 * Durable Object storage (or anything with the same get/put/delete shape).
 * The state is one JSON document split across chunk keys so it can outgrow a
 * single value. Writes go through one Durable Object, so there are no races.
 */
export class ChunkedStorageStore {
  constructor(storage) { this.storage = storage; }

  async load() {
    const count = await this.storage.get('state:chunks');
    if (!count) return null;
    const keys = Array.from({ length: count }, (_, index) => `state:${index}`);
    const parts = await this.storage.get(keys);
    return JSON.parse(keys.map(key => parts.get(key) ?? '').join(''));
  }

  async save(state) {
    const text = JSON.stringify(state);
    const chunks = [];
    for (let offset = 0; offset < text.length; offset += CHUNK_CHARS) chunks.push(text.slice(offset, offset + CHUNK_CHARS));
    const previous = (await this.storage.get('state:chunks')) ?? 0;
    const entries = Object.fromEntries(chunks.map((chunk, index) => [`state:${index}`, chunk]));
    entries['state:chunks'] = chunks.length;
    await this.storage.put(entries);
    const stale = [];
    for (let index = chunks.length; index < previous; index += 1) stale.push(`state:${index}`);
    if (stale.length) await this.storage.delete(stale);
  }
}
