# Contributing

Thanks for helping. This project aims to stay small, free to run, and easy for a club volunteer to deploy.

## Setup

```bash
npm ci
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

## Before opening a pull request

```bash
npm run check   # type check, tests, build
```

- Money rules live in `src/shared/domain.ts` with unit tests in `tests/domain.test.ts`. Change both together.
- Every new write route must: check the role on the server, validate the body with Zod, guard edits with the record's `version`, and add an audit row in the same `db.batch` as the change. Add a case to `tests/api.test.ts`.
- Schema changes go in a new numbered file in `migrations/`; never edit a migration that has shipped.
- Keep the free-tier budget in mind: no password hashing or other heavy CPU work in a request (10 ms limit), no new paid services.
- Write interface text in plain, sentence-case English that says what happens ("Record payment", not "Submit").

## Reporting bugs

Open an issue with what you did, what you expected and what happened. Security problems go through [SECURITY.md](SECURITY.md) instead.
