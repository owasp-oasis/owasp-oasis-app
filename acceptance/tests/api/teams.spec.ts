import { expect, test, unique } from '../support/fixtures';

test.describe('teams', () => {
  test('create a team, request to join, approve, and appear as a member', async ({ as, request }) => {
    const owner = await as('owner');
    const newcomer = await as('newcomer');
    const name = unique('Team');
    const created = await owner.api.post('/api/teams', { data: { name, description: 'Acceptance team', logo_key: 'shield', membership_mode: 'request' } });
    expect(created.status(), await created.text()).toBe(200);
    const { team } = await created.json();
    expect(team).toMatchObject({ name, owner_login: 'acc-owner', status: 'active', membership_mode: 'request' });

    expect((await owner.api.post('/api/teams', { data: { name } })).status()).toBe(409);

    const requested = await newcomer.api.post(`/api/teams/${team.id}/join-requests`, { data: { action: 'request' } });
    expect(await requested.json()).toMatchObject({ ok: true, requested: true });
    expect((await newcomer.api.post(`/api/teams/${team.id}/join-requests`, { data: { action: 'request' } })).status()).toBe(409);

    const detail = await (await owner.api.get(`/api/teams/${team.id}`)).json();
    const joinRequest = detail.join_requests.find((r: { requester_login: string }) => r.requester_login === 'acc-newcomer');
    expect(joinRequest).toBeTruthy();

    expect((await newcomer.api.post(`/api/teams/${team.id}/join-requests`, { data: { action: 'resolve', request_id: joinRequest.id, status: 'accepted' } })).status()).toBe(403);
    const resolved = await owner.api.post(`/api/teams/${team.id}/join-requests`, { data: { action: 'resolve', request_id: joinRequest.id, status: 'accepted' } });
    expect(await resolved.json()).toMatchObject({ ok: true, status: 'accepted' });

    const mine = await (await newcomer.api.get('/api/teams/mine')).json();
    expect(mine.teams).toContainEqual(expect.objectContaining({ id: team.id, role: 'member' }));

    const leaderboard = await request.get('/api/teams/leaderboard?period=90d');
    expect((await leaderboard.json()).ok).toBe(true);
  });

  test('invite-only teams refuse join requests', async ({ as }) => {
    const owner = await as('admin');
    const member = await as('member');
    const { team } = await (await owner.api.post('/api/teams', { data: { name: unique('Closed'), membership_mode: 'invite_only' } })).json();
    expect((await member.api.post(`/api/teams/${team.id}/join-requests`, { data: { action: 'request' } })).status()).toBe(403);
  });

  test('team creation needs a session and a valid logo', async ({ anon, as }) => {
    expect((await anon.api.post('/api/teams', { data: { name: unique('Anon') } })).status()).toBe(401);
    expect((await (await as('member')).api.post('/api/teams', { data: { name: unique('Logo'), logo_key: 'skull' } })).status()).toBe(400);
  });
});
