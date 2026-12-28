// A small browser stand-in for tests that drive the worker app: it sends
// the Origin header and keeps cookies between calls.
export interface TestClient {
  cookies: Map<string, string>
  call(path: string, body?: unknown, form?: boolean, ip?: string): Promise<Response>
}

export function makeTestClient(origin: string, send: (request: Request) => Response | Promise<Response>): TestClient {
  const cookies = new Map<string, string>()

  async function call(path: string, body?: unknown, form = false, ip?: string): Promise<Response> {
    const headers = new Headers({ origin })
    if (ip) headers.set('cf-connecting-ip', ip)
    if (cookies.size) headers.set('cookie', [...cookies].map(([k, v]) => `${k}=${v}`).join('; '))
    if (body !== undefined) headers.set('content-type', form ? 'application/x-www-form-urlencoded' : 'application/json')
    const res = await send(
      new Request(`${origin}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        body: body === undefined ? undefined : form ? new URLSearchParams(body as Record<string, string>) : JSON.stringify(body),
      }),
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

  return { cookies, call }
}

// Stands in for the email binding and keeps the newest enrolment link.
export function makeMailbox() {
  let link: URL | undefined
  const send = async (message: { text: string }) => {
    const match = message.text.match(/https:\/\/\S+/)
    if (match) link = new URL(match[0])
    return {}
  }
  return {
    send,
    lastLink(): URL {
      if (!link) throw new Error('no enrolment link was sent')
      return link
    },
  }
}

// Follows an emailed enrolment link. The client then holds a magic-link
// session, which may only add a passkey.
export async function enrolByEmail(client: TestClient, mailbox: ReturnType<typeof makeMailbox>, email: string): Promise<void> {
  const asked = await client.call('/auth/sign-in/magic-link', { email })
  if (asked.status !== 200) throw new Error(`link request failed: ${asked.status}`)
  const token = mailbox.lastLink().searchParams.get('token') ?? ''
  const confirmed = await client.call('/auth/enrol', { token }, true)
  const location = confirmed.headers.get('location') ?? ''
  if (!location.endsWith('/auth/passkeys')) throw new Error(`enrolment failed: ${confirmed.status} ${location}`)
}

// The full way in for a new user: enrol by email, add a passkey, then sign
// in with it. `device` is a SoftAuthenticator.
export async function signInWithNewPasskey(
  client: TestClient,
  mailbox: ReturnType<typeof makeMailbox>,
  device: { register(o: object): unknown; assert(o: object): unknown },
  email: string,
  origin: string,
): Promise<void> {
  const ceremony = async (optionsPath: string, verifyPath: string, respond: (o: object) => unknown) => {
    const { challenge } = (await (await client.call(optionsPath)).json()) as { challenge: string }
    const res = await client.call(verifyPath, { response: respond({ challenge, origin, rpId: new URL(origin).hostname }) })
    if (res.status !== 200) throw new Error(`${verifyPath} failed: ${res.status}`)
  }
  await enrolByEmail(client, mailbox, email)
  await ceremony('/auth/passkey/generate-register-options', '/auth/passkey/verify-registration', (o) => device.register(o))
  client.cookies.clear()
  await ceremony('/auth/passkey/generate-authenticate-options', '/auth/passkey/verify-authentication', (o) => device.assert(o))
}
