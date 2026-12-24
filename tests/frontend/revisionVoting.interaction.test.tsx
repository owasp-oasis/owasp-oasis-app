import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import PRPanel, { type PanelPR } from '../../src/components/PRPanel/PRPanel'

vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ user: { login: 'validator' } }),
}))
vi.mock('../../src/context/WorkspaceContext', () => ({
  useWorkspace: () => ({ preferences: { keyboardShortcuts: false } }),
}))
vi.mock('../../src/context/StarPromptContext', () => ({
  useStarPrompt: () => ({ remind: vi.fn() }),
}))
vi.mock('../../src/analytics', () => ({ trackReviewEngagement: vi.fn() }))
vi.mock('../../src/components/PRPanel/SummaryTab', () => ({ default: () => null }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('offers voting on the new revision after the Workspace syncs', async () => {
  let liveHead = 'revision-1'
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    ok: true, head_sha: liveHead, title: 'Candidate fix', body: '', user: { login: 'author' },
  })))
  const pr: PanelPR = {
    id: 1, number: 1, title: 'Candidate fix', repo_name: 'test-repo',
    state: 'open', html_url: 'https://github.com/example/test-repo/pull/1',
    consensus_accept: 0, consensus_modify: 0, consensus_reject: 0,
    head_sha: 'revision-1',
  }
  const onClose = vi.fn()
  const onVoteSuccess = vi.fn()
  const priorVote = new Map([[1, 'accept' as const]])
  const panel = (candidate: PanelPR, votes = priorVote) => (
    <MemoryRouter><PRPanel pr={candidate} myVotes={votes} onClose={onClose} onVoteSuccess={onVoteSuccess} /></MemoryRouter>
  )
  const view = render(panel(pr))
  expect(await screen.findByText(/You voted/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull()

  liveHead = 'revision-2'
  view.rerender(panel({ ...pr, head_sha: liveHead }, new Map()))
  expect(await screen.findByRole('button', { name: 'Accept' })).toBeTruthy()
  expect(screen.queryByText(/You voted/)).toBeNull()
})
