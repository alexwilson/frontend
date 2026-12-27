// Decap CMS uses createHashHistory; bare hashes get canonicalised to
// '/'-prefixed paths, so we use the canonical shape from the start.
export const PENDING_HASH = '/cms-pending-signin'

export function pendingCallbackURL(): string {
  const u = new URL(window.location.href)
  u.hash = PENDING_HASH
  return u.href
}

// The auth worker's own sign-in page. It returns to the pending URL, where
// the resume probe takes over.
export function signInPageURL(authUrl: string): string {
  const u = new URL('/auth/sign-in', authUrl)
  u.searchParams.set('callbackURL', pendingCallbackURL())
  return u.href
}

export function startedFromPending(): boolean {
  return window.location.hash === `#${PENDING_HASH}`
}
