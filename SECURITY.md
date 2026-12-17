# Security policy

This app holds members' names, Gmail addresses, phone numbers and what each person has paid, so please report security problems privately.

## Reporting a vulnerability

Use GitHub's **Report a vulnerability** button on the repository's *Security* tab (private vulnerability reporting). Please include the steps to reproduce and what an attacker could gain. Don't open a public issue for security problems.

You can expect an acknowledgement within a week. Fixes are released through the normal deploy pipeline, and the advisory is published once deployments have had time to update.

## Scope

In scope: the Worker API, authentication and sessions, role checks, the audit log, the database schema, the React app and the GitHub workflows in this repository.

Out of scope: Cloudflare, Google and GitHub themselves; denial of service against free-tier limits; findings that need an already-compromised admin or owner Google account.

## Design summary

See the *Security* section of the [README](README.md) for how sign-in, sessions, authorisation, forged-request protection, input validation, the audit log and backups work.

## Operator checklist

- Keep `OWNER_EMAIL` and `IP_HASH_SALT` as Worker secrets, never in the repository.
- Give the Cloudflare API token only *Workers* and *D1 › Edit* permissions on your account.
- Make a new join link (Settings) if the old one leaks beyond the club.
- Keep the backup private key offline; anyone with it can read the backups.
- Review the audit log after any surprise in the numbers.
