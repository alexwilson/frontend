// End-to-end flow through the real worker app and the real better-auth
// config: sign in with a passkey, link the CMS provider, mint a token. Only
// D1, email and GitHub are replaced. This is the test that fails when
// better-auth and its own dependencies do not fit together (the 1.7 upgrade
// broke the token mint while every unit test passed).
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { eq } from 'drizzle-orm'
import { makeTestDb } from './test-db'
import { SoftAuthenticator } from './soft-authenticator'
import { makeMailbox, makeTestClient, signInWithNewPasskey } from './test-client'
import { account, allowedEmail, session, user } from '../schema'
import * as accounts from '../domain/accounts'
import { appByProviderId } from '../apps/registry'

const t = makeTestDb()
vi.mock('drizzle-orm/d1', () => ({ drizzle: () => t.db }))

const EMAIL = 'me@example.com'
const ORIGIN = 'https://auth.test'
const DONE = 'https://app.test/done'
const ISS = encodeURIComponent('https://github.com/login/oauth')
const mailbox = makeMailbox()
const env = {
  AUTH_DB: {},
  EMAIL: { send: mailbox.send },
  EMAIL_FROM: 'auth@mail.test',
  BASE_URL: ORIGIN,
  TRUSTED_ORIGINS: 'https://app.test',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  GITHUB_CMS_CLIENT_ID: 'cms-id',
  GITHUB_CMS_CLIENT_SECRET: 'cms-secret',
}

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

// GitHub App user tokens: 8 hours, with a single-use refresh token. The
// token names the authorization code, so the stub knows whose it is.
const appTokens = (name: string) => ({
  access_token: `ghu_${name}`,
  expires_in: 28800,
  refresh_token: `ghr_${name}`,
  refresh_token_expires_in: 15897600,
  token_type: 'bearer',
  scope: '',
})
const tokenRequests: URLSearchParams[] = []

async function stubGitHub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init)
  const url = request.url
  if (url.includes('/login/oauth/access_token')) {
    const body = new URLSearchParams(await request.text())
    tokenRequests.push(body)
    return json(appTokens(body.get('grant_type') === 'refresh_token' ? 'refreshed' : (body.get('code') ?? '')))
  }
  if (url.includes('api.github.com/applications/')) return new Response(null, { status: 204 })
  // The code "stranger" stands for a GitHub account with another email.
  const email = request.headers.get('authorization')?.includes('ghu_stranger') ? 'stranger@example.com' : EMAIL
  if (url.includes('api.github.com/user/emails')) return json([{ email, primary: true, verified: true }])
  if (url.includes('api.github.com/user')) return json({ id: email === EMAIL ? 42 : 43, login: 'me', name: 'Me', email })
  throw new Error(`unexpected fetch: ${url}`)
}

describe('sign in, link the CMS provider, mint a token', () => {
  const client = makeTestClient(ORIGIN, (request) => app.fetch(request, env as never))
  const { cookies, call } = client
  let app: typeof import('../index').default

  async function authorizeState(res: Response): Promise<string> {
    const { url } = (await res.json()) as { url: string }
    return new URL(url).searchParams.get('state') ?? ''
  }
  const cmsAccounts = () => t.db.select().from(account).where(eq(account.providerId, 'github-cms')).all()
  const accessToken = async (res: Response) => {
    const { jwt } = (await res.json()) as { jwt: string }
    return JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).access_token as string
  }

  beforeAll(async () => {
    vi.stubGlobal('fetch', stubGitHub)
    app = (await import('../index')).default
    await t.db.insert(allowedEmail).values({ email: EMAIL, createdAt: new Date().toISOString() }).run()
  })
  afterAll(() => {
    vi.unstubAllGlobals()
    t.close()
  })

  it('does not start a session from a provider callback', async () => {
    // The HTTP route that starts a provider sign-in is closed, so the flow
    // is started through the API to reach the callback at all.
    const { createAuth } = await import('../auth')
    const start = (await createAuth(env as never).api.signInSocial({
      body: { provider: 'github-cms', callbackURL: DONE },
      headers: new Headers({ origin: ORIGIN }),
      asResponse: true,
    })) as Response
    for (const cookie of start.headers.getSetCookie()) {
      const [name, value] = cookie.split(';')[0].split(/=(.*)/s)
      cookies.set(name, value)
    }

    const callback = await call(`/auth/callback/github-cms?code=c0&state=${await authorizeState(start)}&iss=${ISS}`)
    expect(callback.headers.get('location')).toContain('/auth/error?error=')
    expect(await t.db.select().from(session).all()).toHaveLength(0)
    // The callback still made a user and an account row before the session
    // was refused. Clear them so the next test starts as a new user.
    cookies.clear()
    await t.db.delete(account).run()
    await t.db.delete(user).run()
  })

  it('signs in with a passkey', async () => {
    await signInWithNewPasskey(client, mailbox, new SoftAuthenticator(), EMAIL, ORIGIN)
    await t.db.update(user).set({ role: 'admin' }).where(eq(user.email, EMAIL)).run()

    expect((await t.db.select().from(session).all()).map((s) => s.authMethod)).toEqual(['passkey'])
  })

  it('asks for a link before the CMS provider is linked', async () => {
    const res = await call('/auth/app/cms/token', {})
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ needsLink: true, provider: 'github-cms' })
  })

  it('does not link a GitHub account with another email', async () => {
    const start = await call('/auth/link-social', { provider: 'github-cms', callbackURL: DONE })
    const callback = await call(`/auth/callback/github-cms?code=stranger&state=${await authorizeState(start)}&iss=${ISS}`)

    expect(callback.headers.get('location')).toContain('error=')
    expect(await cmsAccounts()).toHaveLength(0)
  })

  it('links the CMS provider on its own callback path', async () => {
    const start = await call('/auth/link-social', { provider: 'github-cms', callbackURL: DONE })
    expect(start.status).toBe(200)
    const { url } = (await start.clone().json()) as { url: string }
    expect(new URL(url).searchParams.get('redirect_uri')).toBe('https://auth.test/auth/callback/github-cms')

    const callback = await call(`/auth/callback/github-cms?code=linked&state=${await authorizeState(start)}&iss=${ISS}`)
    expect(callback.headers.get('location')).toBe(DONE)
    expect(await cmsAccounts()).toHaveLength(1)
  })

  it('mints a signed token once linked', async () => {
    const res = await call('/auth/app/cms/token', {})
    expect(res.status).toBe(200)
    expect(await accessToken(res)).toBe('ghu_linked')
  })

  it('refreshes without a redirect after the idle sweep clears the token', async () => {
    const idle = await accounts.listIdle(t.db as never, Date.now() + 1000)
    const row = idle.find((r) => r.providerId === 'github-cms')!
    await accounts.clearByRowId(t.db as never, env as never, row, appByProviderId(row.providerId))

    const res = await call('/auth/app/cms/token', {})
    expect(res.status).toBe(200)
    expect(await accessToken(res)).toBe('ghu_refreshed')
    expect(tokenRequests.at(-1)?.get('refresh_token')).toBe('ghr_linked')
  })

  it('mints nothing for a session that did not start with a passkey', async () => {
    await t.db.update(session).set({ authMethod: null }).run()

    const withSession = await call('/auth/app/cms/token', {})
    expect(withSession.status).toBe(401)
    expect(await withSession.json()).toEqual({ error: 'passkey_required' })

    // The app's own identity cookie, without the session cookie.
    for (const name of [...cookies.keys()]) if (!name.includes('auth.id')) cookies.delete(name)
    expect(cookies.size).toBe(1)
    const withIdentityCookie = await call('/auth/app/cms/token', {})
    expect(withIdentityCookie.status).toBe(401)
  })
})
