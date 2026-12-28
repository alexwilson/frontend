import { Hono, type MiddlewareHandler } from 'hono'
import { cors } from 'hono/cors'
import { createAuth } from './auth'
import { appById, appByProviderId } from './apps/registry'
import { handleAppToken, handleAppSignOut } from './app-token'
import { handleManage } from './manage'
import { handlePasskeys } from './passkeys'
import { handleSignIn, redirectToSignIn } from './sign-in'
import { handleEnrol } from './enrolment'
import { dbFor } from './domain/db'
import { handleScheduled } from './cron'
import { renderErrorPageFromCode } from './views/error'
import { applyHtmlSecurityHeaders } from './views/headers'
import { validateEnv, type Env } from './env'

export type { Env } from './env'

function trustedOrigins(env: Env): string[] {
  return env.TRUSTED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
}

const app = new Hono<{ Bindings: Env }>()

app.use('*', async (c, next) => {
  validateEnv(c.env)
  await next()
})

// Per-IP rate limit. No-op if the binding isn't configured.
const rateLimit: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const limiter = c.env.RATE_LIMITER
  if (limiter) {
    const ip = c.req.header('cf-connecting-ip') ?? 'unknown'
    const { success } = await limiter.limit({ key: `${c.req.path}:${ip}` })
    if (!success) return c.text('Too Many Requests', 429)
  }
  await next()
}

// CORS — scoped to SPA-callable routes only. Routes called same-origin or
// server-to-server (admin UI, better-auth's admin plugin endpoints) do NOT
// echo CORS, which keeps allow-list enumeration limited to the smaller
// SPA-facing surface.
const corsMiddleware = cors({
  origin: (origin, c) => (trustedOrigins(c.env).includes(origin) ? origin : null),
  credentials: true,
  allowMethods: ['GET', 'POST', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
  maxAge: 86400,
})

// Apply CORS to /auth/* except management routes (server-rendered, same-
// origin) and better-auth's admin plugin API (server-side calls only via
// auth.api.* — never called from a browser SPA).
app.use('/auth/*', async (c, next) => {
  const path = c.req.path
  if (
    path === '/auth/manage' ||
    path === '/auth/passkeys' ||
    path === '/auth/sign-in' ||
    path === '/auth/sign-in/magic-link' ||
    path === '/auth/enrol' ||
    path.startsWith('/auth/passkey/') ||
    path.startsWith('/auth/admin/')
  ) {
    return next()
  }
  return corsMiddleware(c, next)
})

// Only a passkey session has full access. A magic-link session exists to
// enrol a passkey: it may reach the paths below and nothing else. Any other
// session is treated the same way. See ADR 0014.
function openToEnrolmentSession(path: string): boolean {
  return (
    path === '/auth/passkeys' ||
    path.startsWith('/auth/passkey/') ||
    path === '/auth/sign-in' ||
    path === '/auth/sign-in/magic-link' ||
    path === '/auth/enrol' ||
    path === '/auth/sign-out' ||
    path === '/auth/get-session' ||
    path === '/auth/error' ||
    path === '/auth/jwks'
  )
}

app.use('/auth/*', async (c, next) => {
  if (!c.req.header('cookie') || openToEnrolmentSession(c.req.path)) return next()
  const current = await createAuth(c.env).api.getSession({
    headers: c.req.raw.headers,
    query: { disableRefresh: true },
  })
  if (!current || current.session.authMethod === 'passkey') return next()
  if (c.req.method === 'GET' && c.req.path === '/auth/manage') return redirectToSignIn(c, '/auth/manage')
  return c.json({ error: 'passkey_required' }, 401)
})

// Per-app capability endpoint. POST-only per RFC 6749 §3.2 — GET would leak
// the requested scope to URL bars, server logs, and Referer headers.
// `:id` matches anything; appById gates on the registry. Unknown ids 404
// before any auth work happens.
app.post('/auth/app/:id/token', async (c) => {
  const plugin = appById(c.req.param('id'))
  if (!plugin) return c.notFound()
  const auth = createAuth(c.env)
  return handleAppToken(c, auth, plugin)
})

// Intercept sign-out to revoke per-app credentials + clear per-app JWT #1
// cookies before better-auth clears the session.
app.post('/auth/sign-out', async (c) => {
  const auth = createAuth(c.env)
  return handleAppSignOut(c, auth)
})

// Server-rendered admin UI. Same handler for GET (render) + POST (mutate).
app.get('/auth/manage', async (c) => {
  const auth = createAuth(c.env)
  return handleManage(c, auth)
})
app.post('/auth/manage', rateLimit, async (c) => {
  const auth = createAuth(c.env)
  return handleManage(c, auth)
})

// Server-rendered sign-in page. The passkey ceremony runs only here.
app.get('/auth/sign-in', async (c) => {
  const auth = createAuth(c.env)
  return handleSignIn(c, auth)
})

// Server-rendered page where a signed-in user manages their own passkeys.
app.get('/auth/passkeys', async (c) => {
  const auth = createAuth(c.env)
  return handlePasskeys(c, auth)
})

// Enrolment confirm page. The emailed link opens it; the plugin's own GET
// endpoint would sign in without a click, so it is not reachable.
app.on(['GET', 'POST'], '/auth/enrol', rateLimit, async (c) => {
  const auth = createAuth(c.env)
  return handleEnrol(c, auth, dbFor(c.env))
})
app.all('/auth/magic-link/verify', (c) => c.notFound())

// Rate limited before better-auth: both work without a session. A link
// request can send an email, and a sign-in challenge writes a row.
app.post('/auth/sign-in/magic-link', rateLimit, async (c) => {
  const auth = createAuth(c.env)
  return auth.handler(c.req.raw)
})
app.get('/auth/passkey/generate-authenticate-options', rateLimit, async (c) => {
  const auth = createAuth(c.env)
  return auth.handler(c.req.raw)
})

// A provider callback must never start a session: providers are linked to a
// signed-in user, and this is the only route that starts an OAuth flow
// without one. See ADR 0014.
app.all('/auth/sign-in/social', (c) => c.notFound())

// Error landing page — better-auth's onAPIError.errorURL redirects here
// with ?error=<code>. Public; no auth gate (the user usually isn't signed
// in when seeing this).
app.get('/auth/error', (c) => {
  applyHtmlSecurityHeaders(c)
  c.header('cache-control', 'no-store')
  return c.html(renderErrorPageFromCode(c.req.query('error')))
})

// RFC 9207 issuer check for app providers. better-auth 1.7 takes a generic
// provider's issuer only from OIDC discovery, which the app providers do
// not use, so the check runs here before the callback. See ADR 0013.
app.get('/auth/callback/:providerId', async (c, next) => {
  const expected = appByProviderId(c.req.param('providerId'))?.oauthConfig(c.env).issuer
  const received = c.req.query('iss')
  if (expected && received && received !== expected) {
    console.error('OAuth issuer mismatch', { expected, received: received.slice(0, 200) })
    return c.redirect('/auth/error?error=issuer_mismatch')
  }
  return next()
})

// Everything else under /auth/* is owned by better-auth.
app.all('/auth/*', async (c) => {
  const auth = createAuth(c.env)
  return auth.handler(c.req.raw)
})

// Workers' module syntax: `fetch` for HTTP, `scheduled` for cron triggers
// (configured in wrangler.toml [triggers]).
export default {
  fetch: app.fetch,
  scheduled: handleScheduled,
}
