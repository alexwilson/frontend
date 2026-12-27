// Magic-link enrolment through the real worker app and the real plugin,
// with the email binding replaced by a spy. Covers the zero-passkey rule
// and what a magic-link session may do. See ADR 0014.
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { eq } from 'drizzle-orm'
import { makeTestDb } from './test-db'
import { SoftAuthenticator } from './soft-authenticator'
import { makeTestClient } from './test-client'
import { allowedEmail, passkey, session, user, verification } from '../schema'

const t = makeTestDb()
vi.mock('drizzle-orm/d1', () => ({ drizzle: () => t.db }))

const EMAIL = 'new@example.com'
const OTHER = 'other@example.com'
const ORIGIN = 'https://auth.test'
const RP_ID = 'auth.test'
// Keeps the newest link so later tests can follow it.
let lastLink: URL
const send = vi.fn(async (message: { to: string; from: string; subject: string; text: string }) => {
  const match = message.text.match(/https:\/\/\S+/)
  if (match) lastLink = new URL(match[0])
  return {}
})
const env = {
  AUTH_DB: {},
  EMAIL: { send },
  EMAIL_FROM: 'auth@mail.test',
  BASE_URL: ORIGIN,
  TRUSTED_ORIGINS: 'https://auth.test,https://app.test',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  GITHUB_CLIENT_ID: 'id',
  GITHUB_CLIENT_SECRET: 'secret',
  GITHUB_CMS_CLIENT_ID: 'cms-id',
  GITHUB_CMS_CLIENT_SECRET: 'cms-secret',
}

describe('magic-link enrolment', () => {
  const { cookies, call } = makeTestClient(ORIGIN, (request) => app.fetch(request, env as never))
  const device = new SoftAuthenticator()
  let app: typeof import('../index').default

  // better-auth limits link requests per IP when NODE_ENV is production, as
  // it is in CI. Each request comes from a new address so the limit, which
  // is not under test here, does not hide a send.
  let requests = 0
  const requestLink = (email: string, extra: Record<string, string> = {}) =>
    call('/auth/sign-in/magic-link', { email, ...extra }, false, `203.0.113.${++requests}`)

  async function addPasskey(): Promise<void> {
    const options = await call('/auth/passkey/generate-register-options')
    const { challenge } = (await options.json()) as { challenge: string }
    const res = await call('/auth/passkey/verify-registration', {
      response: device.register({ challenge, origin: ORIGIN, rpId: RP_ID }),
    })
    expect(res.status).toBe(200)
  }

  beforeAll(async () => {
    app = (await import('../index')).default
    await t.db.insert(allowedEmail).values({ email: EMAIL, createdAt: new Date().toISOString() }).run()
  })
  beforeEach(() => {
    send.mockClear()
  })
  afterAll(() => t.close())

  it('sends nothing to an email that is not on the allowlist', async () => {
    const res = await requestLink('stranger@example.com')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: true })
    expect(send).not.toHaveBeenCalled()
  })

  it('answers the same way when the send fails', async () => {
    send.mockRejectedValueOnce(new Error('E_RECIPIENT_PLAN_RESTRICTED'))
    const res = await requestLink(EMAIL)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: true })
  })

  it('sends an allowlisted email a link to the confirm page', async () => {
    const res = await requestLink(EMAIL, { callbackURL: 'https://app.test/elsewhere' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: true })

    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toMatchObject({ to: EMAIL, from: 'auth@mail.test' })
    expect(lastLink.origin + lastLink.pathname).toBe(`${ORIGIN}/auth/enrol`)
    expect([...lastLink.searchParams.keys()]).toEqual(['token'])
  })

  it('stores the token hashed', async () => {
    const token = lastLink.searchParams.get('token') ?? ''
    expect(token).not.toBe('')
    const rows = await t.db.select().from(verification).all()
    expect(rows.length).toBeGreaterThan(0)
    expect(JSON.stringify(rows)).not.toContain(token)
  })

  const token = () => lastLink.searchParams.get('token') ?? ''
  const confirm = (origin = ORIGIN) =>
    app.fetch(
      new Request(`${ORIGIN}/auth/enrol`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: token() }),
      }),
      env as never,
    )

  it('opens a confirm page that names the email and does not use up the link', async () => {
    expect((await requestLink(EMAIL)).status).toBe(200)
    for (let visit = 0; visit < 2; visit++) {
      const res = await call(lastLink.pathname + lastLink.search)
      expect(res.status).toBe(200)
      expect(res.headers.get('cache-control')).toContain('no-store')
      expect(res.headers.get('referrer-policy')).toBe('same-origin')
      const html = await res.text()
      expect(html).toContain(EMAIL)
      expect(html).toContain('action="/auth/enrol"')
    }
    expect(await t.db.select().from(session).all()).toHaveLength(0)
  })

  it('does not sign in on a plain GET of the plugin endpoint', async () => {
    const res = await call(`/auth/magic-link/verify?token=${token()}&callbackURL=%2Fauth%2Fpasskeys`)
    expect(res.status).toBe(404)
    expect(await t.db.select().from(session).all()).toHaveLength(0)
  })

  it('refuses a confirm sent from another origin', async () => {
    for (const origin of ['https://app.test', 'https://evil.test']) {
      expect((await confirm(origin)).status).toBe(403)
    }
    expect(await t.db.select().from(session).all()).toHaveLength(0)
  })

  it('creates a magic-link session when the link is confirmed', async () => {
    const res = await call('/auth/enrol', { token: token() }, true)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`${ORIGIN}/auth/passkeys`)

    const rows = await t.db.select().from(session).all()
    expect(rows).toHaveLength(1)
    expect(rows[0].authMethod).toBe('magic-link')
    const me = await t.db.select().from(user).where(eq(user.email, EMAIL)).get()
    expect(me?.emailVerified).toBe(true)
  })

  it('rejects a link that was already used', async () => {
    const page = await app.fetch(new Request(lastLink), env as never)
    expect(page.status).toBe(302)
    expect(page.headers.get('location')).toBe('/auth/error?error=INVALID_TOKEN')

    const res = await confirm()
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toContain('/auth/error?error=INVALID_TOKEN')
    expect(await t.db.select().from(session).all()).toHaveLength(1)
  })

  describe('a magic-link session', () => {
    it('can open the passkeys page', async () => {
      const res = await call('/auth/passkeys')
      expect(res.status).toBe(200)
      expect(await res.text()).toContain('/auth/sign-in')
    })

    it('is not treated as signed in by the sign-in page', async () => {
      const res = await call('/auth/sign-in?callbackURL=%2Fauth%2Fmanage')
      expect(res.status).toBe(200)
      expect(await res.text()).toContain('id="passkey-sign-in"')
    })

    it('is sent from the manage page to the sign-in page', async () => {
      await t.db.update(user).set({ role: 'admin' }).where(eq(user.email, EMAIL)).run()
      const res = await call('/auth/manage')
      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/auth/sign-in?callbackURL=%2Fauth%2Fmanage')
    })

    it('cannot post to the manage page', async () => {
      const res = await call('/auth/manage', { _action: 'allow-email', email: 'x@example.com' }, true)
      expect(res.status).toBe(401)
      expect(await t.db.select().from(allowedEmail).all()).toHaveLength(1)
    })

    it('cannot call the admin API', async () => {
      const res = await call('/auth/admin/list-users')
      expect(res.status).toBe(401)
    })

    it('cannot get an app token', async () => {
      const res = await call('/auth/app/cms/token', {})
      expect(res.status).toBe(401)
      expect(await res.json()).not.toHaveProperty('needsLink')
    })

    it('cannot start an account link', async () => {
      const res = await call('/auth/link-social', { provider: 'github-cms', callbackURL: `${ORIGIN}/done` })
      expect(res.status).toBe(401)
    })

    it('can register a passkey', async () => {
      await addPasskey()
      expect(await t.db.select().from(passkey).all()).toHaveLength(1)
    })
  })

  it('does not let another trusted origin call the passkey or link endpoints', async () => {
    const preflight = (path: string) =>
      app.fetch(
        new Request(`${ORIGIN}${path}`, {
          method: 'OPTIONS',
          headers: { origin: 'https://app.test', 'access-control-request-method': 'POST' },
        }),
        env as never,
      )
    for (const path of ['/auth/passkey/delete-passkey', '/auth/sign-in/magic-link', '/auth/enrol']) {
      expect((await preflight(path)).headers.get('access-control-allow-origin')).toBeNull()
    }
    expect((await preflight('/auth/app/cms/token')).headers.get('access-control-allow-origin')).toBe('https://app.test')
  })

  it('sends nothing once the user has a passkey', async () => {
    const res = await requestLink(EMAIL)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: true })
    expect(send).not.toHaveBeenCalled()
  })

  describe('recovery by an admin', () => {
    it('signs in with the passkey to get a full session', async () => {
      cookies.clear()
      const options = await call('/auth/passkey/generate-authenticate-options')
      const { challenge } = (await options.json()) as { challenge: string }
      const res = await call('/auth/passkey/verify-authentication', {
        response: device.assert({ challenge, origin: ORIGIN, rpId: RP_ID }),
      })
      expect(res.status).toBe(200)
      expect((await call('/auth/manage')).status).toBe(200)
    })

    it('ends the enrolment session once a passkey session exists', async () => {
      const rows = await t.db.select().from(session).all()
      expect(rows.map((r) => r.authMethod)).toEqual(['passkey'])
    })

    it('removes the passkeys and sessions of another user', async () => {
      await t.db.insert(user).values({
        id: 'u-other', name: 'Other', email: OTHER, emailVerified: true,
        createdAt: new Date(), updatedAt: new Date(),
      } as never).run()
      await t.db.insert(allowedEmail).values({ email: OTHER, createdAt: new Date().toISOString() }).run()
      await t.db.insert(passkey).values({
        id: 'pk-other', userId: 'u-other', publicKey: 'k', credentialID: 'c-other',
        counter: 0, deviceType: 'singleDevice', backedUp: false,
      } as never).run()
      await t.db.insert(session).values({
        id: 's-other', userId: 'u-other', token: 'tok-other',
        expiresAt: new Date(Date.now() + 3600_000), createdAt: new Date(), updatedAt: new Date(),
      } as never).run()

      expect((await requestLink(OTHER)).status).toBe(200)
      expect(send).not.toHaveBeenCalled()

      const res = await call('/auth/manage', { _action: 'delete-passkeys', userId: 'u-other' }, true)
      expect(res.status).toBe(303)
      expect(await t.db.select().from(passkey).where(eq(passkey.userId, 'u-other')).all()).toHaveLength(0)
      expect(await t.db.select().from(session).where(eq(session.userId, 'u-other')).all()).toHaveLength(0)
      expect(await t.db.select().from(passkey).all()).toHaveLength(1)

      expect((await requestLink(OTHER)).status).toBe(200)
      expect(send).toHaveBeenCalledTimes(1)
    })

    it('refuses to remove the admin\'s own passkeys', async () => {
      const me = await t.db.select().from(user).where(eq(user.email, EMAIL)).get()
      const res = await call('/auth/manage', { _action: 'delete-passkeys', userId: me!.id }, true)
      expect(res.status).toBe(200)
      expect(await t.db.select().from(passkey).all()).toHaveLength(1)
    })
  })
})
