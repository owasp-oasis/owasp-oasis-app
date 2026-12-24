import { describe, expect, it } from 'vitest'
import { demoModesAllowed } from '../../src/lib/demoModes'

describe('demo mode hosts', () => {
  it.each(['localhost', '127.0.0.1', '[::1]', 'oasis.localhost', 'preview.owasp-oasis.org', 'PREVIEW.owasp-oasis.org', 'abc123-owasp-oasis-app-preview.example.workers.dev'])(
    'allows %s', host => expect(demoModesAllowed(host)).toBe(true),
  )

  it.each(['www.owasp-oasis.org', 'owasp-oasis.org', 'www.owasp-oasis.com', 'owasp-oasis.com', 'preview.owasp-oasis.org.attacker.example', 'workers.dev.example.com', ''])(
    'refuses %s', host => expect(demoModesAllowed(host)).toBe(false),
  )
})
