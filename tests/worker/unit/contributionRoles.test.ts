import { describe, expect, it } from 'vitest';
import { SIGNUP_ROLE_CHOICES } from '../../../src/components/ContributionRoles/roles';

import { CONTRIBUTION_INTEREST_IDS, validateRegistrationInterests } from '../../../worker/registrationInterests';

describe('signup interest validation', () => {
  it('matches the UI choices and deduplicates selected interests', () => {
    expect([...CONTRIBUTION_INTEREST_IDS]).toEqual(SIGNUP_ROLE_CHOICES.map(choice => choice.id));
    expect(validateRegistrationInterests(['steward', 'other', 'steward'], '  Docs  ')).toEqual({
      ok: true, value: { interests: ['steward', 'other'], other: 'Docs' },
    });
  });
  it('rejects invalid choices, missing or unsolicited Other text, and oversized input', () => {
    for (const [choices, other] of [[['admin'], ''], [['other'], '  '], [['validator'], 'text'], [['other'], 'a'.repeat(241)], ['steward', '']]) {
      expect(validateRegistrationInterests(choices, other).ok).toBe(false);
    }
    expect(validateRegistrationInterests(undefined, undefined)).toEqual({ ok: true, value: null });
  });
});

describe('contribution role choices', () => {
  it('offers Developer immediately before Other', () => {
    expect(SIGNUP_ROLE_CHOICES.slice(-2)).toEqual([
      { id: 'developer', name: 'Developer', description: 'Build and improve the OASIS workspace and website.' },
      { id: 'other', name: 'Other', description: 'Share another way you would like to contribute.' },
    ]);
    expect(validateRegistrationInterests(['developer'], '')).toEqual({
      ok: true, value: { interests: ['developer'], other: '' },
    });
  });
  it('presents the repo security steward/owner interest without changing its stored id', () => {
    const steward = SIGNUP_ROLE_CHOICES.find(role => role.id === 'steward');
    expect(steward).toEqual({
      id: 'steward',
      name: 'Repo Security Steward/Owner',
      description: 'Lead OASIS security work for a repository.',
    });
    expect(SIGNUP_ROLE_CHOICES.slice(0, 3)).toContain(steward);
  });
});
