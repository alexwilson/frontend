// Sign-in page — pure rendering. The inline script runs the WebAuthn
// sign-in ceremony straight from the button click.
import { page } from './layout'
import { esc } from './components'
import { PASSKEY_API_JS } from './passkeys'
import { ENROLMENT_LINK_TTL_SECONDS } from '../enrolment'

export interface RenderSignInPageOpts {
  /** Already validated by safeCallbackURL. */
  callbackURL: string
}

export function renderSignInPage(opts: RenderSignInPageOpts): string {
  const githubFallback = `/auth/manage/sign-in?callbackURL=${encodeURIComponent(opts.callbackURL)}`
  const body = `
    <section>
      <h2>Sign in</h2>
      <p id="passkey-error" role="alert" class="flash flash-err" hidden></p>
      <button type="button" id="passkey-sign-in" data-callback="${esc(opts.callbackURL)}">Sign in with a passkey</button>
      <p><small><a href="${esc(githubFallback)}">Use GitHub instead</a></small></p>
    </section>
    <section>
      <details>
        <summary>No passkey yet?</summary>
        <form id="enrol-form">
          <fieldset role="group">
            <input id="enrol-email" type="email" required autocomplete="email" placeholder="Email" aria-label="Email"/>
            <button type="submit" class="secondary" style="white-space:nowrap">Email me a link</button>
          </fieldset>
        </form>
        <p id="enrol-status" role="status" hidden></p>
      </details>
    </section>
    ${SIGN_IN_JS}`

  return page({ title: 'auth · sign in', headerTitle: 'auth · sign in', body })
}

const SIGN_IN_JS = `<script>
(function(){
  ${PASSKEY_API_JS}
  var button = document.getElementById('passkey-sign-in')
  button.addEventListener('click', async function(){
    error.hidden = true
    button.disabled = true
    try {
      if (!window.PublicKeyCredential || !PublicKeyCredential.parseRequestOptionsFromJSON) {
        throw new Error('This browser does not support passkeys.')
      }
      var options = await api('generate-authenticate-options')
      // The plugin always sends "preferred"; the worker rejects a sign-in
      // without user verification, so ask for it.
      options.userVerification = 'required'
      var credential = await navigator.credentials.get({
        publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options)
      })
      await api('verify-authentication', { response: credential.toJSON() })
      location.assign(button.getAttribute('data-callback'))
    } catch (e) {
      fail(e)
      button.disabled = false
    }
  })

  var form = document.getElementById('enrol-form')
  var status = document.getElementById('enrol-status')
  form.addEventListener('submit', async function(event){
    event.preventDefault()
    var res = await fetch('/auth/sign-in/magic-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: document.getElementById('enrol-email').value })
    }).catch(function(){ return null })
    // The answer is the same for every email, so the page cannot tell
    // whether a link was sent.
    status.textContent = res && res.ok
      ? 'If that address can enrol, a link is on its way. It works once and expires in ${ENROLMENT_LINK_TTL_SECONDS / 60} minutes.'
      : res && res.status === 429 ? 'Too many requests. Try again in a minute.' : 'Something went wrong. Try again.'
    status.hidden = false
  })
})()
</script>`
