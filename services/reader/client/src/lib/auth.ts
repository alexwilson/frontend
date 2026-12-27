const TOKEN_URL = "https://alexwilson.tech/auth/token"
const SIGN_IN_URL = "https://alexwilson.tech/auth/sign-in"
const STALE_MS = 10 * 60_000

let token: string | null = null
let fetchedAt = 0

async function mint(): Promise<string | null> {
  try {
    const res = await fetch(TOKEN_URL, { credentials: "include" })
    if (res.ok) return ((await res.json()) as { token?: string }).token ?? null
  } catch {
    // unreachable / signed out
  }
  return null
}

export async function ensureToken(): Promise<string | null> {
  if (!token || Date.now() - fetchedAt > STALE_MS) {
    token = await mint()
    fetchedAt = Date.now()
  }
  return token
}

export async function refreshToken(): Promise<string | null> {
  token = await mint()
  fetchedAt = Date.now()
  return token
}

// The auth service owns sign-in. It sends the browser back here after.
export function signIn(): void {
  window.location.href = `${SIGN_IN_URL}?callbackURL=${encodeURIComponent(window.location.href)}`
}
