// Enrolment confirm page — pure rendering. The emailed link opens this
// page; only the button signs in. See ADR 0014.
import { page } from './layout'
import { esc } from './components'

export interface RenderEnrolPageOpts {
  email: string
  token: string
}

export function renderEnrolPage(opts: RenderEnrolPageOpts): string {
  const body = `
    <section>
      <h2>Set up a passkey</h2>
      <p>This link signs in <strong>${esc(opts.email)}</strong> so that you can add a passkey.</p>
      <p><small>Continue only if this is your address and you asked for the link.</small></p>
      <form method="post" action="/auth/enrol">
        <input type="hidden" name="token" value="${esc(opts.token)}"/>
        <button type="submit">Continue</button>
      </form>
    </section>`

  return page({ title: 'auth · set up a passkey', headerTitle: 'auth · set up a passkey', body })
}
