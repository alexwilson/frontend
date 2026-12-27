import { describe, it, expect, vi, afterAll } from 'vitest'
import { makeTestDb } from './test-db'

const t = makeTestDb()
vi.mock('drizzle-orm/d1', () => ({ drizzle: () => t.db }))

import app from '../index'
import { safeCallbackURL } from '../sign-in'

const env = {
  AUTH_DB: {},
  BASE_URL: 'https://auth.test',
  TRUSTED_ORIGINS: 'https://auth.test,https://app.test',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  GITHUB_CLIENT_ID: 'id',
  GITHUB_CLIENT_SECRET: 'secret',
  GITHUB_CMS_CLIENT_ID: 'cms-id',
  GITHUB_CMS_CLIENT_SECRET: 'cms-secret',
}

const get = (path: string) => app.fetch(new Request(`https://auth.test${path}`), env as never)

afterAll(() => t.close())

describe('safeCallbackURL', () => {
  const fallback = 'https://auth.test/auth/passkeys'
  const cases: Array<[string | undefined, string]> = [
    [undefined, fallback],
    ['', fallback],
    ['/auth/manage', 'https://auth.test/auth/manage'],
    ['https://app.test/cms/#/cms-pending-signin', 'https://app.test/cms/#/cms-pending-signin'],
    ['https://evil.test/', fallback],
    ['//evil.test/', fallback],
    ['/\\evil.test/', fallback],
    ['https://app.test.evil.test/', fallback],
    ['https://app.test@evil.test/', fallback],
    ['javascript:alert(1)', fallback],
    ['http://app.test/', fallback],
  ]
  for (const [raw, expected] of cases) {
    it(`${JSON.stringify(raw)} → ${expected}`, () => {
      expect(safeCallbackURL(env as never, raw)).toBe(expected)
    })
  }
})

describe('GET /auth/sign-in', () => {
  it('renders the passkey button with security headers', async () => {
    const res = await get('/auth/sign-in')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    const html = await res.text()
    expect(html).toContain('id="passkey-sign-in"')
    expect(html).toContain('data-callback="https://auth.test/auth/passkeys"')
    expect(html).toContain('id="enrol-form"')
    expect(html).toContain('expires in 30 minutes')
  })

  it('keeps a trusted callback and escapes it', async () => {
    const res = await get(`/auth/sign-in?callbackURL=${encodeURIComponent('https://app.test/cms/?a=1&b="2#/cms-pending-signin')}`)
    expect(await res.text()).toContain('data-callback="https://app.test/cms/?a=1&amp;b=%222#/cms-pending-signin"')
  })

  it('drops an untrusted callback', async () => {
    const res = await get(`/auth/sign-in?callbackURL=${encodeURIComponent('https://evil.test/')}`)
    const html = await res.text()
    expect(html).not.toContain('evil.test')
    expect(html).toContain('data-callback="https://auth.test/auth/passkeys"')
  })
})

describe('pages that need a session', () => {
  it('/auth/manage sends a signed-out visitor to the sign-in page', async () => {
    const res = await get('/auth/manage')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/auth/sign-in?callbackURL=%2Fauth%2Fmanage')
  })

  it('/auth/passkeys sends a signed-out visitor to the sign-in page', async () => {
    const res = await get('/auth/passkeys')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/auth/sign-in?callbackURL=%2Fauth%2Fpasskeys')
  })
})

describe('rate limit', () => {
  const limited = { ...env, RATE_LIMITER: { limit: async () => ({ success: false }) } }
  const send = (path: string, method: string) =>
    app.fetch(new Request(`https://auth.test${path}`, { method, headers: { origin: 'https://auth.test' } }), limited as never)

  it('covers the sign-in challenge, which needs no session and writes a row', async () => {
    expect((await send('/auth/passkey/generate-authenticate-options', 'GET')).status).toBe(429)
  })

  it('covers link requests', async () => {
    expect((await send('/auth/sign-in/magic-link', 'POST')).status).toBe(429)
  })
})
