# 0015. Keep GitHub user tokens; encrypt and expire the refresh token

Date: 2026-12-27

## Status

Proposed

Extends [0010](./0010-idle-revocation-cron.md).

## Context

The CMS acts on GitHub as the signed-in user. The worker stores, per
user, an 8-hour access token and a 6-month refresh token for the
`github-cms` App. The cron (ADR 0010) revokes idle access tokens but
keeps the refresh token, which is stored in plain text in D1.

We want users to stay signed in to the CMS without re-authorising, and we
want to hold as little long-lived GitHub credential as possible.

Options considered:

- Installation tokens. Nothing is stored per user and nobody
  re-authorises. But commits and pull requests come from the App's bot,
  GitHub no longer checks the user's repo access, and Decap's GitHub
  backend expects a user token (`/user`, collaborator permission,
  `viewer`).
- No refresh token, and a GitHub redirect every 8 hours. Stores nothing,
  but interrupts editing and needs a live GitHub browser session.
- Keep user tokens with a refresh token (OAuth offline access) and limit
  the exposure of what is stored.

GitHub documents `offline_access` for GitHub Apps since October 2026. An
App with token expiry on gets a refresh token with or without the scope,
and there is no documented way to decline it. Refresh tokens are single
use: each refresh returns a new pair and the old one stops working.

## Decision

We will keep user-to-server tokens.

- The `github-cms` provider requests `scope=offline_access`, to state the
  intent. It does not change what GitHub returns for this App.
- We will turn on better-auth's `encryptOAuthTokens`, so tokens in D1 are
  encrypted with a key derived from `BETTER_AUTH_SECRET`.
- The cron will also delete the refresh token of an account that has had
  no token issued for 30 days. The next visit needs one GitHub redirect.
- Unlink will delete the GitHub grant, not only the access token.

## Consequences

- Commits stay attributed to the user's GitHub account, and GitHub still
  enforces the user's own repo access.
- A leak of D1 alone no longer yields GitHub tokens. A leak of D1 and
  `BETTER_AUTH_SECRET` still does.
- The stored refresh token lives at most 30 days past the last use, not
  6 months.
- A long-lived credential is still stored per user. Only installation
  tokens remove that.
- Rotating `BETTER_AUTH_SECRET` makes stored tokens unreadable, and every
  user relinks once.
- Two requests that refresh the same account row at once can lose the
  single-use refresh token and force a relink. This exists today and is
  not fixed by this decision.
