# Passkey sign-in

Date: 2026-12-27
Status: Draft, for review. Decisions are in ADR 0014 and ADR 0015.

## Goal

Sign-in uses passkeys only. GitHub stops being an identity provider and
stays as a capability provider: the CMS still gets a `ghu_*` token through
the lazy link and the token broker (ADR 0004, ADR 0005).

## Non-goals

- Changing the token broker, the two JWTs or the scope model.
- Installation tokens or a GitHub API proxy. Commits stay attributed to
  the user's own GitHub account.
- Step-up checks for admin actions.
- OIDC provider mode.

## What GitHub did for us, and what replaces it

| Job | Today | After |
|---|---|---|
| Prove who is signing in | GitHub OAuth | Passkey assertion |
| Prove the user owns the email | GitHub verified email | Magic-link click at enrolment |
| Gate sign-up | Allowlist hook on user create | Same hook, unchanged |
| Recover a lost credential | Sign in with GitHub again | A second passkey, or an admin deletes the user's passkeys |

## Flows

### Sign-in

1. An app sends the browser to `GET /auth/sign-in?callbackURL=<url>`.
2. The page has one button. It calls the passkey ceremony directly from
   the click, with no username field (discoverable credentials).
3. On success the worker sets the session cookie and the page navigates to
   `callbackURL`.

The ceremony runs on the worker's own page so the WebAuthn call is made
straight from a user gesture, and so `/auth/manage` and the CMS share one
sign-in surface.

### Enrolment

1. An admin adds the email to the allowlist in `/auth/manage`.
2. The user enters the email on `/auth/sign-in`. The worker sends a
   single-use link that expires in 30 minutes.
3. The link opens a confirm page that names the email. The button there
   creates a session marked `authMethod = 'magic-link'` and lands on
   `/auth/passkeys`.
4. The user registers a passkey. From then on the link endpoint sends
   nothing for that email.

### Recovery

An admin deletes the user's passkeys in `/auth/manage`. The account then
has zero passkeys and enrolment works again. For the only admin, the
break-glass is a `wrangler d1` delete on the `passkey` table.

### CMS capability

Unchanged. A passkey session calls `POST /auth/app/cms/token`, gets
`401 {needsLink}` the first time, links `github-cms` once, and is then
refreshed silently.

## Contract

### Routes

| Route | Owner | Notes |
|---|---|---|
| `GET /auth/sign-in` | worker view | Public. `callbackURL` must be same-origin or a trusted origin. |
| `GET /auth/passkeys` | worker view | Needs a session. Lists, adds and removes the user's passkeys. |
| `/auth/passkey/*` | passkey plugin | Register, authenticate, list, delete, rename. |
| `POST /auth/sign-in/magic-link` | magic-link plugin | Always answers the same way. |
| `GET /auth/enrol` | worker view | Confirm page. Shows the email; changes nothing. |
| `POST /auth/enrol` | worker | Signs in. Same-origin only. Single use. |
| `/auth/magic-link/verify` | blocked | 404. It would sign in on a GET. |
| `/auth/sign-in/social` | blocked | 404 for every provider. A provider is linked, never signed in with. |

### Passkey settings

- RP ID: the host of `BASE_URL` (`alexwilson.tech`).
- Allowed origin: `BASE_URL` only. Ceremonies run only on pages the worker
  serves, so SPA origins in `TRUSTED_ORIGINS` are not accepted.
- User verification: required. Resident key: required. The plugin asks
  for user verification but does not check it, so the worker checks the
  flag in the plugin's `afterVerification` hooks.
- The plugin's sign-in options always say `userVerification: preferred`,
  and this cannot be configured. The sign-in page must set it to
  `required` before it calls `navigator.credentials.get`. Otherwise an
  authenticator may skip verification and the worker then rejects the
  sign-in.

### Schema

- New table `passkey`, as declared by the plugin: `id`, `name`,
  `public_key`, `user_id`, `credential_id`, `counter`, `device_type`,
  `backed_up`, `transports`, `created_at`, `aaguid`.
- New column `session.auth_method`: `'passkey' | 'magic-link'`.
  Set in the session create hook from the endpoint that created the
  session. A session on any other path is refused. `input: false`.

### Session rules

| `authMethod` | Token broker | `/auth/manage` | `/auth/passkeys` |
|---|---|---|---|
| `passkey` | yes | yes | yes |
| `magic-link` | no | no | yes |

Any session that is not `passkey` is refused by one middleware for every path
outside `/auth/passkeys`, `/auth/passkey/*`, `/auth/sign-in`, the link
request and confirm endpoints, sign-out, `get-session`, the error page and the
JWKS. This also covers the admin API and account linking.

### Email

- Cloudflare Email Service through a `[[send_email]]` binding named
  `EMAIL`, and an `EMAIL_FROM` var.
- `sendMagicLink` sends only when the email is on the allowlist and the
  user has zero passkeys. Tokens are stored hashed.
- The worker builds the link itself. It opens the confirm page and, after
  the click, always lands on `/auth/passkeys`, whatever `callbackURL` the
  request carried.
- The sender is `auth@platform.alexwilson.tech`. The sending records live
  under that subdomain, so mail for the root domain is not affected.

### GitHub tokens

See ADR 0015. `offline_access` on the `github-cms` provider,
`encryptOAuthTokens` on, and the cron deletes refresh tokens after 30 idle
days.

## Phases

Each phase deploys alone. Phases 1 and 2 can be reverted.

1. **Passkeys as an extra.** Plugin, `passkey` table, `auth_method`
   column, `/auth/passkeys`. Sign-in is still GitHub.
   Verify: enrol two passkeys in production.
2. **Passkey sign-in.** `/auth/sign-in`, magic-link enrolment, the email
   binding. The CMS and `/auth/manage` send users to `/auth/sign-in`.
   Session rules enforced for `magic-link`.
   Verify: sign in to the CMS and commit with a passkey session; enrol a
   new allowlisted user end to end.
3. **Remove GitHub sign-in.** Drop `socialProviders.github` and its
   secrets, block `/auth/sign-in/social`, delete `provider_id = 'github'`
   account rows, refuse `github` sessions.
   Verify: `signIn.social` with `github` and `github-cms` both fail.
4. **Harden GitHub tokens.** ADR 0015. Independent of phases 1 to 3.

## Open questions

1. Magic links only for accounts with zero passkeys (proposed), or also as
   self-service recovery? The second makes the mailbox a way in.
2. Linking `github-cms` when the GitHub email differs from the user's
   email. Needs a test; may need `allowDifferentEmails`.
3. Does turning on `encryptOAuthTokens` break existing plain-text rows?
   If so, existing users relink once.
4. Is 30 days the right idle period for refresh tokens?
5. Workers Free can only mail verified destination addresses. Is that
   enough, or is Workers Paid needed?
6. Two tabs refreshing one account row at once can lose the single-use
   refresh token. Not new; decide whether to fix it here.

## From the threat audit (2026-12-27)

Fixed in phase 2: a passkey sign-in ends the user's `magic-link`
sessions; the passkey and magic-link endpoints do not answer CORS; admin
recovery revokes sessions before it deletes passkeys; the link opens a
confirm page, so a mail scanner cannot use it up and one user cannot sign
another person in with their own link.

Done in phase 3:

- The session rule allows `passkey` only, in the middleware and in the
  token broker's JWT #1 check. The session hook refuses to create a
  session on any path but the passkey and magic-link ones, and migration
  `0006` deletes the sessions made before that.
- Admin impersonation would create a session on another path, so it no
  longer works. The admin UI never used it.
