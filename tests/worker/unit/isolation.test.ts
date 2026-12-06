import { afterEach, describe, expect, it } from 'vitest';
import {
  canCollectCloudflareAnalytics, canRecordFirstPartyAnalytics, canRunHubSpotSync,
  canRunSyncJobs, rateLimitMax,
} from '../../../worker/capabilities.js';
import {
  configureExternalUrls, githubApi, githubWeb, hubspotApi, resetExternalUrls, resolveExternalUrls,
} from '../../../worker/externalUrls.js';

const OVERRIDES = {
  GITHUB_API_BASE: 'http://127.0.0.1:4500/',
  GITHUB_WEB_BASE: 'http://127.0.0.1:4500',
  HUBSPOT_API_BASE: 'http://127.0.0.1:4500/hubspot',
};

describe('capabilities keep production and preview behaviour unchanged', () => {
  const cases: Array<[string, { sync: boolean; hubspot: boolean; cfAnalytics: boolean; firstParty: boolean }]> = [
    ['production', { sync: true, hubspot: true, cfAnalytics: true, firstParty: true }],
    ['preview', { sync: false, hubspot: false, cfAnalytics: false, firstParty: false }],
    ['development', { sync: false, hubspot: false, cfAnalytics: false, firstParty: true }],
    ['test', { sync: false, hubspot: false, cfAnalytics: false, firstParty: true }],
    ['email-staging', { sync: false, hubspot: false, cfAnalytics: false, firstParty: true }],
    ['acceptance', { sync: true, hubspot: true, cfAnalytics: false, firstParty: true }],
  ];
  for (const [ENVIRONMENT, expected] of cases) {
    it(`${ENVIRONMENT}`, () => {
      const env = { ENVIRONMENT };
      expect({
        sync: canRunSyncJobs(env),
        hubspot: canRunHubSpotSync(env),
        cfAnalytics: canCollectCloudflareAnalytics(env),
        firstParty: canRecordFirstPartyAnalytics(env),
      }).toEqual(expected);
    });
  }
});

describe('rate limit override', () => {
  it('is fixed at 5 outside acceptance', () => {
    expect(rateLimitMax({ ENVIRONMENT: 'production', RATE_LIMIT_MAX: '1000' })).toBe(5);
    expect(rateLimitMax({ ENVIRONMENT: 'preview', RATE_LIMIT_MAX: '1000' })).toBe(5);
  });
  it('can be raised, within a ceiling, in acceptance', () => {
    expect(rateLimitMax({ ENVIRONMENT: 'acceptance' })).toBe(5);
    expect(rateLimitMax({ ENVIRONMENT: 'acceptance', RATE_LIMIT_MAX: '500' })).toBe(500);
    expect(rateLimitMax({ ENVIRONMENT: 'acceptance', RATE_LIMIT_MAX: '999999' })).toBe(10_000);
    expect(rateLimitMax({ ENVIRONMENT: 'acceptance', RATE_LIMIT_MAX: 'nope' })).toBe(5);
    expect(rateLimitMax({ ENVIRONMENT: 'acceptance', RATE_LIMIT_MAX: '0' })).toBe(5);
  });
});

describe('external base URLs', () => {
  afterEach(() => resetExternalUrls());

  it('ignores overrides in production and preview', () => {
    for (const ENVIRONMENT of ['production', 'preview', 'email-staging']) {
      expect(resolveExternalUrls({ ENVIRONMENT, ...OVERRIDES })).toEqual({
        githubApi: 'https://api.github.com',
        githubWeb: 'https://github.com',
        hubspotApi: 'https://api.hubapi.com',
      });
    }
  });

  it('honours overrides in acceptance and strips trailing slashes', () => {
    configureExternalUrls({ ENVIRONMENT: 'acceptance', ...OVERRIDES });
    expect(githubApi('/user')).toBe('http://127.0.0.1:4500/user');
    expect(githubWeb('/login/oauth/access_token')).toBe('http://127.0.0.1:4500/login/oauth/access_token');
    expect(hubspotApi('/crm/v3/objects/contacts')).toBe('http://127.0.0.1:4500/hubspot/crm/v3/objects/contacts');
  });

  it('defaults to the real hosts when nothing is configured', () => {
    configureExternalUrls({ ENVIRONMENT: 'acceptance' });
    expect(githubApi()).toBe('https://api.github.com');
  });

  it('rejects malformed overrides', () => {
    expect(() => resolveExternalUrls({ ENVIRONMENT: 'acceptance', GITHUB_API_BASE: 'not a url' })).toThrow();
    expect(() => resolveExternalUrls({ ENVIRONMENT: 'acceptance', GITHUB_API_BASE: 'ftp://x.test' })).toThrow();
    expect(() => resolveExternalUrls({ ENVIRONMENT: 'acceptance', GITHUB_API_BASE: 'http://x.test/?a=1' })).toThrow();
  });
});
