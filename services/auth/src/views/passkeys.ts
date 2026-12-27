// Passkeys page — pure rendering. The inline script runs the WebAuthn
// registration ceremony and calls the plugin's endpoints.
import { page } from './layout'
import { esc, formatAgo } from './components'

export interface PasskeyRow {
  id: string
  name?: string | null
  createdAt?: Date | string | null
}

export interface RenderPasskeysPageOpts {
  email: string
  passkeys: PasskeyRow[]
  /** The session came from an enrolment link and cannot be used elsewhere. */
  enrolling?: boolean
}

export function renderPasskeysPage(opts: RenderPasskeysPageOpts): string {
  const rows = opts.passkeys.map((p) => {
    const created = p.createdAt ? `added ${formatAgo(Date.now() - new Date(p.createdAt).getTime())}` : ''
    return `<tr>
      <td>${esc(p.name || 'Unnamed passkey')}</td>
      <td><small>${esc(created)}</small></td>
      <td><button type="button" class="secondary" data-delete-passkey="${esc(p.id)}">Remove</button></td>
    </tr>`
  }).join('')

  const body = `
    <section>
      <h2>Passkeys <small>(${opts.passkeys.length})</small></h2>
      ${opts.passkeys.length
        ? `<figure><table><tbody>${rows}</tbody></table></figure>`
        : '<p><small>No passkeys yet.</small></p>'}
      <p id="passkey-error" role="alert" class="flash flash-err" hidden></p>
      <fieldset role="group">
        <input id="passkey-name" type="text" maxlength="64" placeholder="Name, e.g. MacBook" aria-label="Passkey name"/>
        <button type="button" id="passkey-add" style="white-space:nowrap">Add a passkey</button>
      </fieldset>
      ${opts.enrolling && opts.passkeys.length
        ? '<p><a href="/auth/sign-in" role="button">Sign in with your passkey</a></p>'
        : opts.enrolling
          ? '<p><small>Add a passkey, then <a href="/auth/sign-in">sign in</a> with it.</small></p>'
          : ''}
    </section>
    ${PASSKEYS_JS}`

  return page({
    title: 'auth · passkeys',
    headerTitle: 'auth · passkeys',
    headerRight: `<small>${esc(opts.email)}</small>`,
    body,
  })
}

// Shared by the passkeys and sign-in pages: the error line and a small
// client for the plugin's /auth/passkey/* endpoints.
export const PASSKEY_API_JS = `var error = document.getElementById('passkey-error')
  function fail(e){ error.textContent = (e && e.message) || 'Something went wrong.'; error.hidden = false }
  async function api(path, body){
    var res = await fetch('/auth/passkey/' + path, body === undefined ? {} : {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
    var data = await res.json().catch(function(){ return {} })
    if (!res.ok) throw new Error(data.message || 'Request failed (' + res.status + ')')
    return data
  }`

const PASSKEYS_JS = `<script>
(function(){
  ${PASSKEY_API_JS}
  document.getElementById('passkey-add').addEventListener('click', async function(){
    error.hidden = true
    try {
      if (!window.PublicKeyCredential || !PublicKeyCredential.parseCreationOptionsFromJSON) {
        throw new Error('This browser does not support passkeys.')
      }
      var options = await api('generate-register-options')
      var credential = await navigator.credentials.create({
        publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options)
      })
      var name = document.getElementById('passkey-name').value.trim()
      await api('verify-registration', { response: credential.toJSON(), name: name || undefined })
      location.reload()
    } catch (e) { fail(e) }
  })
  document.querySelectorAll('[data-delete-passkey]').forEach(function(button){
    button.addEventListener('click', async function(){
      if (!confirm('Remove this passkey?')) return
      try {
        await api('delete-passkey', { id: button.getAttribute('data-delete-passkey') })
        location.reload()
      } catch (e) { fail(e) }
    })
  })
})()
</script>`
