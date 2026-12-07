// Typed access to the acceptance environment: the state file written by
// acc:up / global setup, the app's acceptance-control routes, and the fake
// GitHub control API.
import { readFileSync } from 'node:fs';
import { request, type APIRequestContext } from '@playwright/test';

export interface AcceptanceState {
  id: string;
  tier: 'local' | 'cloud';
  status: string;
  base_url: string;
  github_url: string;
  control_token: string;
  github_control_token: string;
  admin_secret: string;
  outbound_blocked_log?: string;
}

export function loadState(): AcceptanceState {
  const path = process.env.ACC_STATE;
  if (!path) throw new Error('ACC_STATE is not set; run through acceptance/playwright.config.ts');
  return JSON.parse(readFileSync(path, 'utf8')) as AcceptanceState;
}

export interface Persona {
  login: string;
  id: number;
  role: 'admin' | 'moderator' | 'member';
}

/** The fake dataset's personas (acceptance/fixtures/github/dataset.json). */
export const PERSONAS = {
  owner: { login: 'acc-owner', id: 910001, role: 'admin' },
  admin: { login: 'acc-admin', id: 910002, role: 'admin' },
  moderator: { login: 'acc-moderator', id: 910003, role: 'moderator' },
  member: { login: 'acc-member', id: 910004, role: 'member' },
  newcomer: { login: 'acc-newcomer', id: 910005, role: 'member' },
} as const satisfies Record<string, Persona>;
export type PersonaName = keyof typeof PERSONAS;

export interface FakeWrite {
  seq: number;
  at: string;
  service: string;
  action: string;
  login?: string;
  [key: string]: unknown;
}

/** Client for the fake GitHub service's control API. */
export class FakeGitHub {
  constructor(private readonly api: APIRequestContext, private readonly state: AcceptanceState) {}

  private headers() {
    return { 'x-control-token': this.state.github_control_token };
  }

  async writes(since = 0): Promise<{ writes: FakeWrite[]; unhandled: unknown[] }> {
    const res = await this.api.get(`${this.state.github_url}/__control/writes?since=${since}`, { headers: this.headers() });
    if (!res.ok()) throw new Error(`fake GitHub writes: ${res.status()} ${await res.text()}`);
    return res.json();
  }

  /** Sequence number of the latest write; pass it to writes() to see only what follows. */
  async mark(): Promise<number> {
    const { writes } = await this.writes();
    return writes.at(-1)?.seq ?? 0;
  }

  async token(login: string): Promise<string> {
    const res = await this.api.post(`${this.state.github_url}/__control/tokens`, { headers: this.headers(), data: { login } });
    if (!res.ok()) throw new Error(`fake GitHub token: ${res.status()} ${await res.text()}`);
    return (await res.json()).token;
  }

  async scenario(...ops: Record<string, unknown>[]) {
    const res = await this.api.post(`${this.state.github_url}/__control/scenario`, { headers: this.headers(), data: { ops } });
    if (!res.ok()) throw new Error(`fake GitHub scenario: ${res.status()} ${await res.text()}`);
    return res.json();
  }

  async fail(rule: { route: string; status: number; method?: string; count?: number }) {
    const res = await this.api.post(`${this.state.github_url}/__control/fail`, { headers: this.headers(), data: rule });
    if (!res.ok()) throw new Error(`fake GitHub fail: ${res.status()} ${await res.text()}`);
    return res.json();
  }

  async stateDump() {
    const res = await this.api.get(`${this.state.github_url}/__control/state`, { headers: this.headers() });
    return res.json();
  }
}

/** Client for the app's /api/__acceptance/* routes. */
export class AppControl {
  constructor(private readonly api: APIRequestContext, private readonly state: AcceptanceState) {}

  private headers() {
    return { 'x-acceptance-control-token': this.state.control_token };
  }

  async health() {
    const res = await this.api.get(`${this.state.base_url}/api/__acceptance/health`, { headers: this.headers() });
    return { status: res.status(), body: res.ok() ? await res.json() : null };
  }

  async persona(persona: Persona, githubToken?: string) {
    const res = await this.api.post(`${this.state.base_url}/api/__acceptance/personas`, {
      headers: this.headers(),
      data: { login: persona.login, github_user_id: persona.id, role: persona.role, github_token: githubToken },
    });
    if (res.status() !== 201) throw new Error(`persona ${persona.login}: ${res.status()} ${await res.text()}`);
    return res.json() as Promise<{ session_id: string; gh_token_cookie: string | null }>;
  }

  async emails(): Promise<{ id: number; recipient: string; subject: string; sender: string }[]> {
    const res = await this.api.get(`${this.state.base_url}/api/__acceptance/emails`, { headers: this.headers() });
    return (await res.json()).emails;
  }
}

export async function newApi(): Promise<APIRequestContext> {
  return request.newContext();
}
