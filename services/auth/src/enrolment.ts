// Magic-link enrolment. A link is sent only to an allowlisted email whose
// user has no passkey, so the link can enrol a first passkey but never
// stand in for one. See ADR 0014.
import type { Env } from './env'
import type { Db } from './domain/db'
import * as allowlist from './domain/allowlist'
import * as passkeys from './domain/passkeys'

export const ENROLMENT_LINK_TTL_SECONDS = 5 * 60

export async function canEnrol(db: Db, email: string): Promise<boolean> {
  if (!(await allowlist.isAllowed(db, email))) return false
  return (await passkeys.countForEmail(db, email)) === 0
}

// Built here, not taken from the request, so the caller cannot choose where
// the link lands.
function enrolmentURL(env: Env, token: string): string {
  const url = new URL('/auth/magic-link/verify', env.BASE_URL)
  url.searchParams.set('token', token)
  url.searchParams.set('callbackURL', '/auth/passkeys')
  url.searchParams.set('errorCallbackURL', '/auth/error')
  return url.href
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
