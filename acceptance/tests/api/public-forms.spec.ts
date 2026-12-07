import { expect, eventually, test, unique } from '../support/fixtures';

const email = (tag: string) => `${unique(tag)}@acceptance.invalid`;

test.describe('public forms', () => {
  test('registration counts, syncs to HubSpot and captures the welcome email @smoke', async ({ anon, request, control, github, env }) => {
    const before = (await (await request.get('/api/count')).json()).count;
    const address = email('reg');
    const since = await github.mark();
    const res = await anon.api.post('/api/register', { data: { name: 'Acceptance Registrant', email: address, role: 'validator', github: 'acc-newcomer' } });
    expect(res.status()).toBe(200);
    expect((await res.json()).message).toBe("Registered successfully. We'll be in touch!");
    expect((await (await request.get('/api/count')).json()).count).toBe(before + 1);

    const again = await anon.api.post('/api/register', { data: { name: 'Acceptance Registrant', email: address, role: 'validator' } });
    expect((await again.json()).message).toBe("You're already registered. We'll be in touch!");

    const run = await request.post('/api/admin/run-hubspot-sync', { headers: { 'X-Admin-Secret': env.admin_secret } });
    expect([202, 409]).toContain(run.status());
    await eventually(async () => (await github.writes(since)).writes.some(w => w.service === 'hubspot' && w.email === address), { message: 'HubSpot contact for the registrant' });
    const captured = await eventually(async () => (await control.emails()).find(e => e.recipient === address), { message: 'captured welcome email' });
    expect(captured.subject).toBeTruthy();
  });

  test('registration validates input', async ({ anon }) => {
    const cases: [Record<string, unknown>, number][] = [
      [{ name: 'A', email: email('short'), role: 'validator' }, 400],
      [{ name: 'Throwaway', email: 'someone@example.com', role: 'validator' }, 400],
      [{ name: 'Bad role', email: email('role'), role: 'overlord' }, 400],
      [{ name: 'Ghost user', email: email('ghost'), role: 'general', github: 'no-such-user-acc' }, 400],
    ];
    for (const [data, status] of cases) {
      const res = await anon.api.post('/api/register', { data });
      expect(res.status(), JSON.stringify(data)).toBe(status);
      expect((await res.json()).ok).toBe(false);
    }
  });

  test('applications are accepted once per role', async ({ anon }) => {
    const data = { name: 'Acceptance Applicant', email: email('apply'), org: 'OASIS QA', why: 'Testing the application form end to end.', role: 'sponsor' };
    const first = await anon.api.post('/api/apply', { data });
    expect(first.status()).toBe(200);
    expect((await first.json()).message).toContain('Application received');
    const second = await anon.api.post('/api/apply', { data });
    expect((await second.json()).message).toContain('already applied');
    const noRole = await anon.api.post('/api/apply', { data: { ...data, email: email('apply2'), role: '' } });
    expect(noRole.status()).toBe(400);
  });

  test('feedback opens a labelled GitHub issue', async ({ anon, github }) => {
    const since = await github.mark();
    const description = `Acceptance feedback ${unique('fb')}: the queue page could use keyboard shortcuts.`;
    const res = await anon.api.post('/api/feedback', { data: { description, severity: 'suggestion', github_username: 'acc-member' } });
    expect(res.status()).toBe(200);
    const issue = (await github.writes(since)).writes.find(w => w.action === 'create_issue');
    expect(issue).toMatchObject({ repo: 'owasp-oasis/owasp-oasis-app', title: '[Suggestion] Preview site feedback' });
    expect(issue?.labels).toEqual(['preview-feedback']);
  });

  test('feedback refuses credentials and unknown users', async ({ anon, github }) => {
    const since = await github.mark();
    const secret = await anon.api.post('/api/feedback', { data: { description: `My token is ghp_${'a'.repeat(36)} please help`, severity: 'bug' } });
    expect(secret.status()).toBe(400);
    const ghost = await anon.api.post('/api/feedback', { data: { description: 'A perfectly normal piece of feedback.', github_username: 'no-such-user-acc' } });
    expect(ghost.status()).toBe(400);
    expect((await github.writes(since)).writes.filter(w => w.action === 'create_issue')).toEqual([]);
  });

  test('GitHub outages surface as service errors, not crashes', async ({ anon, github }) => {
    await github.fail({ route: '/repos/owasp-oasis/owasp-oasis-app/issues$', method: 'POST', status: 502, count: 1 });
    const res = await anon.api.post('/api/feedback', { data: { description: 'Feedback while GitHub is down.', severity: 'other' } });
    expect(res.status()).toBe(502);
    expect((await res.json()).ok).toBe(false);
  });
});
