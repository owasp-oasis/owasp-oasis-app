import { sanitize } from './validation.js';

// Keep in sync with the signup choices; a test asserts parity.
export const CONTRIBUTION_INTEREST_IDS = [
  'validator', 'steward', 'contact', 'operator', 'advocate', 'scout', 'mentor', 'tooling', 'developer', 'other',
] as const;
type Interest = typeof CONTRIBUTION_INTEREST_IDS[number];
export interface RegistrationInterests {
  interests: Interest[];
  other: string;
}

export function validateRegistrationInterests(choices: unknown, other: unknown):
  { ok: true; value: RegistrationInterests | null } | { ok: false; error: string } {
  if (choices === undefined && other === undefined) return { ok: true, value: null };
  if (!Array.isArray(choices) || choices.length > CONTRIBUTION_INTEREST_IDS.length ||
      choices.some(choice => typeof choice !== 'string' || !CONTRIBUTION_INTEREST_IDS.includes(choice as Interest))) {
    return { ok: false, error: 'Invalid contribution interests' };
  }
  if (other !== undefined && typeof other !== 'string') return { ok: false, error: 'Invalid other interest' };
  const interests = [...new Set(choices as Interest[])];
  const detail = sanitize(other);
  if (typeof other === 'string' && other.length > 240) return { ok: false, error: 'Other interest is too long' };
  if (interests.includes('other') ? !detail : !!detail) {
    return { ok: false, error: 'Describe your other interest only when Other is selected' };
  }
  return { ok: true, value: { interests, other: detail } };
}
