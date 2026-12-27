// Sign-in page — pure rendering. The inline script runs the WebAuthn
// sign-in ceremony straight from the button click.
import { page } from './layout'
import { esc } from './components'
import { PASSKEY_API_JS } from './passkeys'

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
})()
</script>`
