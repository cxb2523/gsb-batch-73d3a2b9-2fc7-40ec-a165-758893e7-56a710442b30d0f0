# Contributing to AgentBase

Thanks for helping out! Bug reports, ideas and pull requests are all welcome.

## Getting set up

```sh
git clone https://github.com/optimusprimefaruki/AgentBase.git
cd AgentBase
npm install
npm run dev
```

`npm install` also enables a pre-commit hook (`core.hooksPath=.githooks`) that runs the secret scan.

## Before you open a pull request

Run the same checks CI runs:

```sh
npm run verify
```

It runs the secret scan, lint, format check, typecheck, unit tests, a production build and the
end-to-end tests against the real Electron app.

## Branches and commits

- Branch from `main` and open a pull request; `main` is never pushed to directly.
- Use short branch names such as `feat/<topic>` or `fix/<topic>`.
- Write commits in the [Conventional Commits](https://www.conventionalcommits.org/) style:

| Prefix | Use for |
|---|---|
| `feat:` | user-visible functionality |
| `fix:` | bug fixes |
| `refactor:` | internal changes without behaviour change |
| `test:` | tests only |
| `docs:` | documentation only |
| `chore:` | tooling, dependencies, configuration |
| `ci:` | GitHub Actions |

## Pull requests

Please describe:

1. **What changed** and why.
2. **How to verify** it (commands and clicks).
3. **Screenshots** when the UI changed.
4. **Known gaps**, if any.

## Code guidelines

- TypeScript strict mode, no `any` without a reason.
- Every IPC channel is declared in `src/shared/ipc/contract.ts` with a zod schema.
- Never build shell command strings: pass argument arrays (see `src/main/util/exec.ts`).
- Keep secrets out of files, logs and agent configs: use the keychain (`safeStorage`) and
  environment references.
- Add or update tests with your change.

## Security

- Never commit secrets, `.env` files, build output or large binaries. The pre-commit hook blocks
  common key formats, `.env*`, databases, release binaries and files over 5 MB.
- If you find a vulnerability, please open a minimal issue asking for a private contact instead of
  posting details publicly.
- Pull requests that add workflows using repository secrets or publishing packages need a maintainer's
  explicit approval.
