// Controller for /auth/passkeys — the signed-in user's own passkeys.
// Mutations go from the page's script to the plugin's /auth/passkey/*
// endpoints; this handler only renders.
import type { Context } from 'hono'
import type { Env } from './env'
import type { Auth } from './auth'
import { renderPasskeysPage } from './views/passkeys'
import { applyHtmlSecurityHeaders } from './views/headers'
import { redirectToSignIn } from './sign-in'

export async function handlePasskeys(c: Context<{ Bindings: Env }>, auth: Auth): Promise<Response> {
  const headers = c.req.raw.headers
  const session = await auth.api.getSession({ headers })
  if (!session?.user) return redirectToSignIn(c, '/auth/passkeys')

  const passkeys = await auth.api.listPasskeys({ headers })

  c.header('cache-control', 'private, no-store')
  applyHtmlSecurityHeaders(c)
  return c.html(renderPasskeysPage({
    email: session.user.email,
    passkeys,
    enrolling: session.session.authMethod === 'magic-link',
  }))
}
