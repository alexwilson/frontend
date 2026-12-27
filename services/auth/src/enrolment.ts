// Magic-link enrolment. A link is sent only to an allowlisted email whose
// user has no passkey, so the link can enrol a first passkey but never
// stand in for one. See ADR 0014.
import type { Context } from 'hono'
import { and, eq, gt } from 'drizzle-orm'
import type { Env } from './env'
import type { Auth } from './auth'
import type { Db } from './domain/db'
import { verification } from './schema'
import { renderEnrolPage } from './views/enrol'
import { applyHtmlSecurityHeaders } from './views/headers'
import * as allowlist from './domain/allowlist'
import * as passkeys from './domain/passkeys'

// Long enough for slow mail: a first send to a new mailbox took more than
// five minutes to arrive.
export const ENROLMENT_LINK_TTL_SECONDS = 30 * 60

export async function canEnrol(db: Db, email: string): Promise<boolean> {
  if (!(await allowlist.isAllowed(db, email))) return false
  return (await passkeys.countForEmail(db, email)) === 0
}

// Built here, not taken from the request, so the caller cannot choose where
// the link lands. It opens the confirm page, not the plugin's endpoint.
function enrolmentURL(env: Env, token: string): string {
  const url = new URL('/auth/enrol', env.BASE_URL)
  url.searchParams.set('token', token)
  return url.href
}

// Our own hash, so the confirm page can find a pending link by its token.
export async function hashEnrolmentToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// The email a pending link is for, without using the link up. The row's
// identifier and value are the magic-link plugin's format.
async function pendingEmail(db: Db, token: string): Promise<string | null> {
  const row = await db
    .select({ value: verification.value })
    .from(verification)
    .where(and(
      eq(verification.identifier, `magic-link:${await hashEnrolmentToken(token)}`),
      gt(verification.expiresAt, new Date()),
    ))
    .get()
  if (!row) return null
  try {
    const email = (JSON.parse(row.value) as { email?: unknown }).email
    return typeof email === 'string' ? email : null
  } catch {
    return null
  }
}

type Ctx = Context<{ Bindings: Env }>
const INVALID_LINK = '/auth/error?error=INVALID_TOKEN'

// GET shows who the link signs in and changes nothing, so a mail scanner
// that opens the link does not use it up. POST signs in.
export async function handleEnrol(c: Ctx, auth: Auth, db: Db): Promise<Response> {
  if (c.req.method === 'GET') {
    const token = c.req.query('token') ?? ''
    const email = token ? await pendingEmail(db, token) : null
    if (!email) return c.redirect(INVALID_LINK, 302)
    c.header('cache-control', 'private, no-store')
    applyHtmlSecurityHeaders(c)
    // The token is in this page's URL, so it must not leave in a Referer.
    // Not `no-referrer`: with that, the browser sends `Origin: null` on the
    // form post and the origin check below refuses it.
    c.header('referrer-policy', 'same-origin')
    return c.html(renderEnrolPage({ email, token }))
  }

  // Only our own page may confirm, so a link cannot sign in a person who
  // was sent to it by another site.
  if (c.req.header('Origin') !== c.env.BASE_URL) return c.text('Forbidden — bad origin', 403)
  const token = String((await c.req.parseBody()).token ?? '')
  if (!token) return c.redirect(INVALID_LINK, 302)
  try {
    return await auth.api.magicLinkVerify({
      query: { token, callbackURL: '/auth/passkeys', errorCallbackURL: '/auth/error' },
      headers: c.req.raw.headers,
      asResponse: true,
    })
  } catch (e) {
    console.error('[enrol] confirm failed:', e instanceof Error ? e.message : e)
    return c.redirect(INVALID_LINK, 302)
  }
}

export async function sendEnrolmentLink(env: Env, email: string, token: string): Promise<void> {
  const url = enrolmentURL(env, token)
  if (!env.EMAIL || !env.EMAIL_FROM) {
    if (new URL(env.BASE_URL).hostname === 'localhost') console.warn('[enrol] no email binding; link:', url)
    else console.error('[enrol] EMAIL or EMAIL_FROM is not configured; nothing sent')
    return
  }
  const host = new URL(env.BASE_URL).hostname
  await env.EMAIL.send({
    to: email,
    from: env.EMAIL_FROM,
    subject: `Set up your passkey for ${host}`,
    text: [
      `Open this link to set up a passkey for ${host}:`,
      '',
      url,
      '',
      `The link works once and expires in ${ENROLMENT_LINK_TTL_SECONDS / 60} minutes.`,
      'If you did not ask for it, ignore this email.',
    ].join('\n'),
  })
}
