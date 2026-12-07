import { expect, test } from '../support/fixtures';

test.describe('account', () => {
  test('preferences round-trip and need a session', async ({ as, anon }) => {
    expect((await anon.api.get('/api/preferences/mine')).status()).toBe(401);
    const member = await as('member');
    const saved = await member.api.put('/api/preferences/mine', { data: { languages: ['Python', 'JavaScript'], severities: ['high'], show_team_badges: true } });
    expect(saved.status()).toBe(200);
    const read = await (await member.api.get('/api/preferences/mine')).json();
    expect(read.preferences).toMatchObject({ languages: ['Python', 'JavaScript'], severities: ['high'], show_team_badges: true });
  });

  test('starring the OASIS repositories uses the user’s GitHub token', async ({ as, github }) => {
    const owner = await as('owner');
    const before = await (await owner.api.get('/api/github/stars')).json();
    expect(before.repos.map((r: { full_name: string }) => r.full_name)).toEqual(['OWASP/oasis', 'owasp-oasis/project-overview']);
    const since = await github.mark();
    const starred = await owner.api.post('/api/github/stars');
    expect(starred.status(), await starred.text()).toBe(200);
    expect((await starred.json()).all_starred).toBe(true);
    const writes = (await github.writes(since)).writes.filter(w => w.action === 'star');
    expect(writes.every(w => w.login === 'acc-owner')).toBe(true);
    expect(writes.length).toBe(before.repos.filter((r: { starred: boolean }) => !r.starred).length);
    expect((await (await owner.api.get('/api/github/stars')).json()).all_starred).toBe(true);
  });

  test('an admin can change a registered user’s role', async ({ as, anon }) => {
    // acc-member must be registered (with a GitHub login) for the admin page to manage it.
    await anon.api.post('/api/register', { data: { name: 'Acceptance Member', email: 'acc-member-role@acceptance.invalid', role: 'validator', github: 'acc-member' } });
    const admin = await as('admin');
    const list = await (await admin.api.get('/api/admin/users?q=acc-member-role')).json();
    const user = list.users.find((u: { github: string }) => u.github === 'acc-member');
    expect(user).toBeTruthy();
    try {
      const changed = await admin.api.post(`/api/admin/users/${user.id}/role`, { data: { role: 'moderator', github: 'acc-member' } });
      expect(changed.status(), await changed.text()).toBe(200);
      expect((await changed.json()).user).toMatchObject({ github: 'acc-member', github_user_id: 910004, access_role: 'moderator' });
      // A fresh session for acc-member now carries the new role (the persona route would reset it, so check via the DB-backed list).
      const after = await (await admin.api.get('/api/admin/users?q=acc-member-role')).json();
      expect(after.users.find((u: { id: number }) => u.id === user.id).access_role).toBe('moderator');
    } finally {
      await admin.api.post(`/api/admin/users/${user.id}/role`, { data: { role: 'member', github: 'acc-member' } });
    }
    const self = list.users.find((u: { is_self: boolean }) => u.is_self);
    if (self) expect((await admin.api.post(`/api/admin/users/${self.id}/role`, { data: { role: 'member' } })).status()).toBe(409);
  });
});
