import type { APIRequestContext } from '@playwright/test';
import { expect, test, unique } from '../support/fixtures';

interface Pr { id: number; repo_name: string; number: number; state: string; title: string }

async function openPrs(request: APIRequestContext): Promise<Pr[]> {
  const prs: Pr[] = await (await request.get('/api/workspace/prs')).json();
  return prs.filter(pr => pr.state === 'open');
}

test.describe('PR panel and voting', () => {
  test('PR details, files and comments come from GitHub @smoke', async ({ request }) => {
    const [pr] = await openPrs(request);
    const details = await (await request.get(`/api/pr-panel/${pr.id}/details`)).json();
    expect(details).toMatchObject({ ok: true, number: pr.number, title: pr.title });
    const files = await (await request.get(`/api/pr-panel/${pr.id}/files`)).json();
    expect(files.files.length).toBeGreaterThan(0);
    const comments = await (await request.get(`/api/pr-panel/${pr.id}/comments`)).json();
    expect(Array.isArray(comments.comments)).toBe(true);
    expect((await request.get('/api/pr-panel/999999999/details')).status()).toBe(404);
  });

  test('a vote posts an OASIS comment with the voter’s token and is recorded once', async ({ request, as, github }) => {
    const prs = await openPrs(request);
    const member = await as('newcomer');
    const mine = (await (await member.api.get('/api/votes/mine')).json()).votes.map((v: { pr_id: number }) => v.pr_id);
    const pr = prs.find(p => !mine.includes(p.id));
    test.skip(!pr, 'no open PR left for this persona');
    const summary = `Acceptance check ${unique('vote')}: the fix validates input at the boundary.`;
    const since = await github.mark();
    const res = await member.api.post('/api/vote', { data: { pr_id: pr!.id, decision: 'accept', confidence: 'High', summary } });
    expect(res.status(), await res.text()).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, decision: 'accept' });

    const comment = (await github.writes(since)).writes.find(w => w.action === 'create_comment');
    expect(comment).toMatchObject({ login: 'acc-newcomer', number: pr!.number, comment_id: body.comment_id });
    expect(String(comment?.body)).toContain(summary);

    const votes = (await (await member.api.get('/api/votes/mine')).json()).votes;
    expect(votes).toContainEqual(expect.objectContaining({ pr_id: pr!.id, decision: 'accept' }));
    const again = await member.api.post('/api/vote', { data: { pr_id: pr!.id, decision: 'accept', confidence: 'High', summary } });
    expect(again.status()).toBe(409);
  });

  test('votes are validated before anything reaches GitHub', async ({ request, as, github }) => {
    const [pr] = await openPrs(request);
    const closed = (await (await request.get('/api/workspace/prs')).json()).find((p: Pr) => p.state !== 'open');
    const member = await as('member');
    const since = await github.mark();
    expect((await member.api.post('/api/vote', { data: { pr_id: pr.id, decision: 'maybe' } })).status()).toBe(400);
    expect((await member.api.post('/api/vote', { data: { pr_id: pr.id, decision: 'accept', confidence: 'Sure', summary: 'x' } })).status()).toBe(400);
    expect((await member.api.post('/api/vote', { data: { pr_id: 999999999, decision: 'reject', summary: 'Not a real PR' } })).status()).toBe(404);
    if (closed) expect((await member.api.post('/api/vote', { data: { pr_id: closed.id, decision: 'reject', summary: 'Closed already' } })).status()).toBe(409);
    expect((await github.writes(since)).writes.filter(w => w.action === 'create_comment')).toEqual([]);
  });

  test('signed-out visitors cannot vote, comment or react', async ({ anon, request }) => {
    const [pr] = await openPrs(request);
    expect((await anon.api.post('/api/vote', { data: { pr_id: pr.id, decision: 'accept', confidence: 'High', summary: 'x' } })).status()).toBe(401);
    expect((await anon.api.post(`/api/pr-panel/${pr.id}/comments`, { data: { body: 'hello' } })).status()).toBe(401);
    expect((await anon.api.post(`/api/pr-panel/${pr.id}/react`, { data: { comment_id: 1, reaction: '+1' } })).status()).toBe(401);
  });

  test('comments and reactions go to GitHub as the signed-in user', async ({ request, as, github }) => {
    const [pr] = await openPrs(request);
    const moderator = await as('moderator');
    const since = await github.mark();
    const text = `Discussion ${unique('c')}`;
    const posted = await moderator.api.post(`/api/pr-panel/${pr.id}/comments`, { data: { body: text } });
    expect(posted.status(), await posted.text()).toBe(200);
    const { comment } = await posted.json();
    expect(comment.body).toBe(text);

    const first = await moderator.api.post(`/api/pr-panel/${pr.id}/react`, { data: { comment_id: comment.id, reaction: 'rocket' } });
    expect(await first.json()).toMatchObject({ ok: true, created: true });
    const second = await moderator.api.post(`/api/pr-panel/${pr.id}/react`, { data: { comment_id: comment.id, reaction: 'heart' } });
    expect(await second.json()).toMatchObject({ ok: true, created: false, reaction: 'rocket' });

    const writes = (await github.writes(since)).writes;
    expect(writes.filter(w => w.action === 'create_comment' && w.login === 'acc-moderator')).toHaveLength(1);
    expect(writes.filter(w => w.action === 'create_reaction')).toEqual([expect.objectContaining({ login: 'acc-moderator', content: 'rocket' })]);
    expect((await moderator.api.post(`/api/pr-panel/${pr.id}/comments`, { data: { body: 'x'.repeat(2001) } })).status()).toBe(400);
  });
});
