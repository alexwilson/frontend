// Controller for /auth/sign-in — the one page where a passkey sign-in
// ceremony runs. Apps navigate here with a callbackURL. See ADR 0014.
import type { Context } from 'hono'
import type { Env } from './env'
import type { Auth } from './auth'
import { renderSignInPage } from './views/sign-in'
import { applyHtmlSecurityHeaders } from './views/headers'

type Ctx = Context<{ Bindings: Env }>

const DEFAULT_CALLBACK_PATH = '/auth/passkeys'

// Where to send the browser after sign-in. Only this worker's origin and the
// trusted origins are allowed, so the page cannot be used as an open redirect.
export function safeCallbackURL(env: Env, raw: string | undefined): string {
  const fallback = `${env.BASE_URL}${DEFAULT_CALLBACK_PATH}`
  if (!raw) return fallback
  let url: URL
  try {
    url = new URL(raw, env.BASE_URL)
  } catch {
    return fallback
  }
  const trusted = [env.BASE_URL, ...env.TRUSTED_ORIGINS.split(',').map((s) => s.trim())]
  return trusted.includes(url.origin) ? url.href : fallback
}

export function redirectToSignIn(c: Ctx, returnPath: string): Response {
  return c.redirect(`/auth/sign-in?callbackURL=${encodeURIComponent(returnPath)}`, 302)
}

export async function handleSignIn(c: Ctx, auth: Auth): Promise<Response> {
  const callbackURL = safeCallbackURL(c.env, c.req.query('callbackURL'))
  const session = await auth.api.getSession({ headers: c.req.raw.headers })
  // A magic-link session must still sign in with a passkey.
  if (session?.user && session.session.authMethod !== 'magic-link') return c.redirect(callbackURL, 302)

  c.header('cache-control', 'private, no-store')
  applyHtmlSecurityHeaders(c)
  return c.html(renderSignInPage({ callbackURL }))
}
