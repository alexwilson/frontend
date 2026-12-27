// Passkey registration and sign-in through the real worker app and the real
// plugin, with a software authenticator in place of the browser. Covers the
// settings the plugin does not enforce by default: the allowed origin and
// user verification.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { eq } from 'drizzle-orm'
import { makeTestDb } from './test-db'
import { SoftAuthenticator } from './soft-authenticator'
import { allowedEmail, passkey, session, user } from '../schema'

const t = makeTestDb()
vi.mock('drizzle-orm/d1', () => ({ drizzle: () => t.db }))

const EMAIL = 'me@example.com'
const ORIGIN = 'https://auth.test'
const RP_ID = 'auth.test'
const ISS = encodeURIComponent('https://github.com/login/oauth')
const env = {
  AUTH_DB: {},
  BASE_URL: ORIGIN,
  // A trusted SPA origin that must not be accepted for a WebAuthn ceremony.
  TRUSTED_ORIGINS: 'https://auth.test,https://app.test',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  GITHUB_CLIENT_ID: 'id',
  GITHUB_CLIENT_SECRET: 'secret',
  GITHUB_CMS_CLIENT_ID: 'cms-id',
  GITHUB_CMS_CLIENT_SECRET: 'cms-secret',
}

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

function stubGitHub(input: RequestInfo | URL): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input)
  if (url.includes('/login/oauth/access_token')) {
    return Promise.resolve(json({ access_token: 'gho_test', token_type: 'bearer', scope: 'user:email' }))
  }
  if (url.includes('api.github.com/user/emails')) {
    return Promise.resolve(json([{ email: EMAIL, primary: true, verified: true }]))
  }
  if (url.includes('api.github.com/user')) {
    return Promise.resolve(json({ id: 42, login: 'me', name: 'Me', email: EMAIL }))
  }
  return Promise.reject(new Error(`unexpected fetch: ${url}`))
}

describe('passkeys', () => {
  const cookies = new Map<string, string>()
  const device = new SoftAuthenticator()
  let app: typeof import('../index').default

  async function call(path: string, body?: unknown): Promise<Response> {
    const headers = new Headers({ origin: ORIGIN })
    if (cookies.size) headers.set('cookie', [...cookies].map(([k, v]) => `${k}=${v}`).join('; '))
    if (body !== undefined) headers.set('content-type', 'application/json')
    const res = await app.fetch(
      new Request(`${ORIGIN}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env as never,
    )
    for (const cookie of res.headers.getSetCookie()) {
      const pair = cookie.split(';')[0]
      const eqAt = pair.indexOf('=')
      const value = pair.slice(eqAt + 1)
      if (value) cookies.set(pair.slice(0, eqAt), value)
      else cookies.delete(pair.slice(0, eqAt))
    }
    return res
  }

  async function registerOptions() {
    const res = await call('/auth/passkey/generate-register-options')
    expect(res.status).toBe(200)
    return (await res.json()) as {
      challenge: string
      rp: { id: string }
      authenticatorSelection: { userVerification: string; residentKey: string }
    }
  }

  async function signInChallenge(): Promise<string> {
    const res = await call('/auth/passkey/generate-authenticate-options')
    expect(res.status).toBe(200)
    return ((await res.json()) as { challenge: string }).challenge
  }

  const sessionRows = () => t.db.select().from(session).all()

  beforeAll(async () => {
    vi.stubGlobal('fetch', stubGitHub)
    app = (await import('../index')).default
    await t.db.insert(allowedEmail).values({ email: EMAIL, createdAt: new Date().toISOString() }).run()
  })
  afterAll(() => {
    vi.unstubAllGlobals()
    t.close()
  })


  it('records github as the method of a GitHub session', async () => {
    const start = await call('/auth/sign-in/social', { provider: 'github', callbackURL: `${ORIGIN}/done` })
    const { url } = (await start.json()) as { url: string }
    const state = new URL(url).searchParams.get('state')
    const callback = await call(`/auth/callback/github?code=c1&state=${state}&iss=${ISS}`)
    expect(callback.headers.get('location')).toBe(`${ORIGIN}/done`)

    const rows = await sessionRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].authMethod).toBe('github')
  })

  it('asks the browser for a verified, discoverable credential on our RP ID', async () => {
    const options = await registerOptions()
    expect(options.rp.id).toBe(RP_ID)
    expect(options.authenticatorSelection.userVerification).toBe('required')
    expect(options.authenticatorSelection.residentKey).toBe('required')
  })

  it('rejects a registration made on another trusted origin', async () => {
    const { challenge } = await registerOptions()
    const res = await call('/auth/passkey/verify-registration', {
      response: device.register({ challenge, origin: 'https://app.test', rpId: RP_ID }),
    })
    // The plugin answers 500 for any failed registration.
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(await t.db.select().from(passkey).all()).toHaveLength(0)
  })

  it('rejects a registration without user verification', async () => {
    const { challenge } = await registerOptions()
    const res = await call('/auth/passkey/verify-registration', {
      response: device.register({ challenge, origin: ORIGIN, rpId: RP_ID, userVerified: false }),
    })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(await t.db.select().from(passkey).all()).toHaveLength(0)
  })

  it('registers a passkey for the signed-in user', async () => {
    const { challenge } = await registerOptions()
    const res = await call('/auth/passkey/verify-registration', {
      response: device.register({ challenge, origin: ORIGIN, rpId: RP_ID }),
      name: 'Test device',
    })
    expect(res.status).toBe(200)

    const me = await t.db.select().from(user).where(eq(user.email, EMAIL)).get()
    const rows = await t.db.select().from(passkey).all()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ userId: me?.id, credentialID: device.credentialId, name: 'Test device' })
  })

  it('lists the passkey on the passkeys page', async () => {
    const res = await call('/auth/passkeys')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.text()).toContain('Test device')
  })

  it('rejects a sign-in made on another trusted origin', async () => {
    cookies.clear()
    const challenge = await signInChallenge()
    const res = await call('/auth/passkey/verify-authentication', {
      response: device.assert({ challenge, origin: 'https://app.test', rpId: RP_ID }),
    })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(await sessionRows()).toHaveLength(1)
  })

  it('rejects a sign-in without user verification', async () => {
    cookies.clear()
    const challenge = await signInChallenge()
    const res = await call('/auth/passkey/verify-authentication', {
      response: device.assert({ challenge, origin: ORIGIN, rpId: RP_ID, userVerified: false }),
    })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(await sessionRows()).toHaveLength(1)
  })

  it('signs in with the passkey and records passkey as the method', async () => {
    cookies.clear()
    const challenge = await signInChallenge()
    const res = await call('/auth/passkey/verify-authentication', {
      response: device.assert({ challenge, origin: ORIGIN, rpId: RP_ID }),
    })
    expect(res.status).toBe(200)

    const rows = await sessionRows()
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.authMethod).sort()).toEqual(['github', 'passkey'])

    const who = await call('/auth/get-session')
    expect(((await who.json()) as { user: { email: string } }).user.email).toBe(EMAIL)
  })

  it('skips the sign-in page when already signed in', async () => {
    const res = await call(`/auth/sign-in?callbackURL=${encodeURIComponent('https://app.test/cms/')}`)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('https://app.test/cms/')
  })
})
