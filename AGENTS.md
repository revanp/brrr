# AGENTS.md

## Architecture & Boundaries

- Keep dependencies flowing one way: `ui/` calls `shared/` types and Tauri IPC (`src-tauri/src/`); `src-tauri/src/` delegates database work to `src-tauri/engine/`.
- Do not put database drivers or profile persistence logic in `ui/` or `src-tauri/src/main.rs`. Put it in `src-tauri/engine/src/` (`connection.rs`, `ssh.rs`, `server.rs`, `sqlite.rs`, `csv.rs`, `workspace.rs`, `profiles.rs`, `queries.rs`, `transfer.rs`, `transfers.rs`, `cells.rs`, `types.rs`).
- Do not edit generated artifacts directly: `ui/bundle.*`, `ui/*.woff*`, `src-tauri/gen/`, and `src-tauri/target/`. Running `bun run ui` or `bun run start` regenerates the UI bundle and fonts.
- Keep `shared/api.ts` and `shared/updates.ts` in sync with the IPC commands in `src-tauri/src/main.rs` and `src-tauri/src/updater.rs`.
- Use `bun run bump` (`scripts/version.cjs`) to change versions so `package.json` and `src-tauri/tauri.conf.json` stay in sync; CI fails on version mismatches for `v*` tags.

## Branches, Commits & PRs

- The default branch is `main`. Base feature branches on `main` and target PRs at `main`.
- Use conventional commit messages and PR titles: `type: summary` or `type(scope): summary`. Valid types: `feat`, `fix`, `docs`, `chore`, `refactor`, `test`.
- Keep each PR focused on one logical change. Fill out `.github/pull_request_template.md` and include screenshots or a short recording for UI changes when practical.

## Style & Engineering Principles

- Keep logic simple and inline unless a helper is reused, hides a real boundary, or gives a clear name to a non-trivial step. Do not extract single-use helpers preemptively.
- Validate untrusted input once at the boundary (IPC handler, CSV import, connection string/JSON parser). Pass typed values inward instead of repeating defensive checks.
- Before adding complexity for a speculative race or edge case, explain the concrete failure mode, likelihood, and cost to the user first.
- TypeScript is strict (`tsconfig.json`: `strict`, `verbatimModuleSyntax`, `noUnusedLocals`, `noUnusedParameters`). Avoid `any`; use type-only imports (`import type`) where required.
- Prefer `const`, early returns, and dot notation over unnecessary `let`, `else`, or destructuring.
- Add comments only for non-obvious constraints or surprising behavior, not obvious assignments or control flow.
- Reuse existing UI conventions (`ui/app.css`, `ui/Dialog.tsx`, `ui/Icon.tsx`, MobX stores) instead of introducing new state libraries or parallel styling systems.

## Checks & Testing

- Every new feature must include unit tests for its logic and integration tests covering the relevant component boundaries. Add or extend both in the same PR. Cover success, failure, and relevant edge cases.
- While iterating, run only the build or test needed for what you are changing. Run the full verification suite once before opening a PR.
- Canonical verification commands (matching `.github/workflows/ci.yml`):

  ```sh
  bun run check
  cargo fmt --manifest-path src-tauri/engine/Cargo.toml -- --check
  cargo clippy --manifest-path src-tauri/engine/Cargo.toml --all-targets -- -D warnings
  cargo check --manifest-path src-tauri/Cargo.toml
  ```

- The Husky pre-commit hook (`.husky/pre-commit`) runs `bun run lint`, `bun run typecheck`, `bun run test`, `cargo fmt --check`, and `bun run tauri:test` on every commit.
- `bun run test` runs `tests/*.test.ts` with Bun. Test real implementation helpers (`ui/import.ts`, `ui/schema.ts`, `shared/updates.ts`) rather than duplicating logic or heavily mocking globals.
- `src-tauri/engine/tests/databases.rs`, `tests/servers.test.ts` and parts of `tests/views.test.ts`, `tests/transfer.test.ts` and `tests/users.test.ts` need real servers. The first is `#[ignore]`d and the others skip those tests unless `BRRR_TEST_POSTGRES`, `BRRR_TEST_MYSQL` and, for some, `BRRR_TEST_MARIADB` are set. CI runs them all in the `databases` job, whose service definitions show the images, ports and passwords to use locally. Run them when you change queries, edits or generated SQL.
- For UI or connection-flow changes, also verify manually with `bun run start`.

## Domain Invariants

- **Secrets**: Never write database or SSH passwords to `connections.json` or logs. Secrets go through the OS keyring (`keyring` crate) with session-only fallback. `connections.json` holds only profile metadata and stays `0600`.
- **Saved queries**: Write only text the user explicitly saves, as `0600` files. Never overwrite a taken name without confirmation, and never let a name lead outside its folder. History and unsaved text stay in memory.
- **SQL cell edits & imports**: Require a primary key (and InnoDB on MySQL). Run updates/imports in a single transaction; roll back the batch if the primary key and original edited values fail to match exactly one row.
- **Table filters**: Check column names against the catalog, take operators from the fixed list in `workspace.rs`, and always bind values.
- **Data transfer**: `ui/transfer/plan.ts` writes the SQL and the engine runs it and moves the rows on connections of its own, reading the source from one read-only snapshot. Dropping on the target is off by default, needs the typed name and never cascades. A stopped or failed table keeps none of its new rows unless the user turned that off. Values that don't fit are refused, never changed silently. Saved transfers (`transfers.json`, `0600`) hold no secrets.
- **Users and privileges**: `ui/users/access.ts` writes only what differs from what the server says now. A password is masked in every preview, never enters history or logs, and reaches PostgreSQL as a SCRAM verifier when it's plain ASCII. Revoking never cascades, dropping needs the typed name, and Brrr never offers to drop the account it signs in with.
- **CSV connections**: Read-only. The files are copied into a temporary SQLite database that is opened read-only, and Brrr never writes to the originals.
- **SQLite connections**: Only open files that already exist; never create one from a mistyped path.
- **Destructive DDL**: Drop table/column/index/foreign key actions must never request automatic `CASCADE` and must keep exact-name confirmation.
- **Execution limits**: Keep query/find limits (500 rows/documents per run, 1,000 per page in table tabs), operation timeouts (30s), and CSV import limits (5 MiB, 5,000 rows, 256 columns) intact unless explicitly requested to change them. A data transfer is the exception: it has no row limit, allows 30s per batch rather than per run, and lets building an index take as long as it needs, with Stop.
- **Release signing**: CI builds unsigned installers when `TAURI_SIGNING_PRIVATE_KEY` is absent; do not commit signing keys or hardcode updater secrets.

## Bug prevention

- Reproduce a bug first and add a regression test that fails before the fix when feasible. Explain any missing reproduction or test.
- Cover success, failure and relevant boundaries. For writes, check the persisted state after a failure or cancellation.
- Review the diff for unintended behavior changes. Keep assertions meaningful and report skipped tests and unverified behavior.
- The pre-push hook runs `bun run prepush` for non-deletion pushes. CI also runs `bun run e2e` on Linux. See [testing and coverage](docs/testing.md) for setup, real-server checks and visual review.
