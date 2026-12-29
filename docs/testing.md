# Testing Brrr

Run `bun install --frozen-lockfile` to install the tools and enable Husky. Run `bun run check` for lint, types, Bun tests, Rust engine tests and the production bundle. The pre-push hook runs `bun run prepush` once per push with code changes. Hooks check the local working tree. Pushes to feature branches run lint, type checks, Bun tests and a production UI build on Linux. The full suite runs on pull requests to main (including drafts), pushes to main and version tags. This keeps each PR update to one macOS job.

The main branch requires the Linux, macOS and database checks. Browser tests run inside the Linux check. Copilot review is advisory and depends on author eligibility. Packaging and releases stay on their existing triggers.

## Feature PRs

CI checks the diff from the merge base for PR titles starting with `feat:` or `feat(scope):`, including breaking changes marked with `!`. Add or extend both kinds of tests in the same PR. Run the check locally against your committed changes with `bun scripts/feature-tests.ts "feat: example" origin/main HEAD`.

- Unit tests use `test(...)` in `tests/*.test.ts` or Rust test functions under a crate’s `src/`.
- Integration tests use `tests/*.integration.test.ts`, Playwright specs in `e2e/`, or Rust test functions in a crate’s `tests/`. Existing Bun cases gated on PostgreSQL, MySQL or MariaDB with `test.skipIf` also count as integration tests.

The check looks for added lines in test cases using these conventions. Reviewers still verify that assertions exercise the feature and that the relevant suites ran. A changed helper alone may need an explicit test case.

## Browser tests

```sh
bunx playwright install --with-deps chromium webkit firefox
bun run e2e
```

For a quick run, install Chromium alone and use `bun run e2e --project chromium`. Playwright loads the production UI and forwards database requests over stdin to a Rust process with a fresh SQLite database per test. The fixture simulates profile storage and update checks. Use `bun run start` to check native dialogs, keyring integration and the desktop window.

The connection dialog has a Linux Chromium screenshot baseline. Inspect the expected, actual and diff images under `test-results/` or in the CI failure artifact. For an intentional redesign, run `bun run e2e --project chromium -g "SQLite connection layout" --update-snapshots=changed` on Linux, inspect the new image and include it in the PR. CI keeps failure artifacts for seven days.

## Risk coverage

| Risk | Automated evidence | Remaining checks |
| --- | --- | --- |
| Stale edits, partial imports | SQLite and real-server atomic edit tests, CSV mapping in `tests/import.test.ts` | Exercise CSV upload through the desktop picker and force a duplicate key mid-import |
| Accidental deletion | Exact-name view drop and surviving table in Playwright, SQL assertions in `tests/alter.test.ts` and `tests/transfer.test.ts` | Verify table, column and foreign key dialogs on server drivers |
| Transfer interrupted | Both PostgreSQL and MySQL destinations tested for stop and rollback in `engine/tests/databases.rs` | Disconnect the network during a batch |
| Exposed credentials | Session fallback file contents and Unix mode in `profiles.rs`, preview masking in `tests/users.test.ts` | Exercise OS keyrings on each platform |
| Lost work | Cancel closing a dirty query in Playwright, overwrite and path tests in `queries.rs` | Quit with several unsaved tabs |
| Incorrect results | Paging, filters, cancellation and limits in Rust, SQL execution in three browsers | Check desktop responsiveness with large tables |

## Real databases

Use disposable servers only. These tests create and drop objects. The `databases` job in [CI](../.github/workflows/ci.yml) lists images and the four `BRRR_TEST_*` URLs for PostgreSQL, MySQL, MariaDB and MongoDB. With those servers ready and variables exported, run both commands.

```sh
cargo test --manifest-path src-tauri/engine/Cargo.toml --test databases -- --ignored
bun test tests/servers.test.ts tests/views.test.ts tests/transfer.test.ts tests/users.test.ts
```
