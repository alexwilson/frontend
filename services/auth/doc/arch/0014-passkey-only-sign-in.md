# 0014. Passkeys as the only sign-in method

Date: 2026-12-27

## Status

Proposed

Amends [0000](./0000-centralised-auth-service.md) and
[0001](./0001-use-better-auth.md): the identity layer no longer uses a
GitHub App.

## Context

Sign-in uses a GitHub App with `user:email` (ADR 0000). GitHub proves who
the user is, proves they own the email, and acts as recovery. The service
is therefore only as strong as each user's GitHub account, and it needs a
second GitHub App that exists only for identity.

Passkeys are phishing-resistant and need no third party. But a passkey
can only be registered to a user who already exists, so something else
must cover first enrolment and recovery.

better-auth 1.7 registers generic OAuth providers as ordinary social
providers (ADR 0013). `POST /auth/sign-in/social` with
`provider: 'github-cms'` can therefore start a sign-in through a
capability App. Removing the `github` provider alone does not remove
GitHub as a way in.

Options for enrolment and recovery:

- Keep GitHub sign-in as a fallback. Least work, but the system stays as
  strong as GitHub and the passkey adds only convenience.
- Admin-issued enrolment links. No email sender needed, but custom token
  code, and the email is never verified.
- Magic links by email. Uses a bundled plugin and verifies the email. If
  they work for any account, the mailbox becomes a second way in.

## Decision

We will make passkeys the only way to sign in.

- We will use the `@better-auth/passkey` plugin with RP ID
  `alexwilson.tech` and `BASE_URL` as the only allowed origin. The plugin
  uses the request's `Origin` header when no origin is set, so we always
  set it.
- We will require user verification. The plugin requests it but does not
  check the result, so the worker checks the flag after verification.
- We will serve one sign-in page from the worker at `/auth/sign-in`. Apps
  navigate to it; they do not run the ceremony themselves.
- We will use magic links for enrolment only. A link is sent only when
  the email is on the allowlist and the user has zero passkeys.
- We will record how each session was created in `session.auth_method`.
  The token broker and `/auth/manage` accept only `passkey` sessions. A
  `magic-link` session can only manage passkeys.
- Recovery is an admin deleting the user's passkeys, which reopens
  enrolment.
- We will remove the `github` social provider and block
  `/auth/sign-in/social` for all providers. Linking a capability App
  through `/auth/link-social` stays.

## Consequences

- No GitHub account compromise can sign in to this service. A GitHub
  compromise still reaches the content repo directly.
- One GitHub App and one secret pair are removed.
- The email on a user row is verified by the enrolment click, as it was
  by GitHub before.
- Account recovery is ours. A user who loses every passkey is locked out
  until an admin acts. The only admin needs a second passkey, or
  `wrangler d1` access.
- The mailbox matters only while an account has zero passkeys. An
  attacker who controls the mailbox of an allowlisted, not yet enrolled
  user can enrol first.
- Enrolment depends on Cloudflare Email Service, which is in beta. If it
  is down, new users cannot enrol; existing users are not affected.
- RP ID `alexwilson.tech` lets any subdomain start a ceremony. The
  server-side origin check is what rejects an assertion made on a
  taken-over subdomain, so that setting is security-critical (see
  ADR 0007). Tests cover it with a software authenticator.
- `session.auth_method` is a new invariant: every code path that creates
  a session must set it, and an unset value must be refused.
- The worker now serves client-side script for the ceremony, which the
  HTML CSP must allow.
