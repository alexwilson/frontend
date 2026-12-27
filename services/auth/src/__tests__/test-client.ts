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
