# Brrr

Brrr is a desktop database client for **PostgreSQL, MySQL, MongoDB, and SQLite** on macOS, Windows, and Linux. It also queries **CSV files** with SQL. Browse tables and collections, run queries in separate tabs, inspect SQL column definitions, and export results to CSV.

![Brrr showing the explorer, SQL editor, and customer results](docs/workspace.png)

## Install

Download a prebuilt installer from [GitHub Releases](https://github.com/revanp/brrr/releases) (stable `v*` releases or the rolling `nightly` prerelease from `main`):

| Platform | Package |
| --- | --- |
| macOS (Apple Silicon / Intel) | DMG (`macos-arm64`, `macos-x64`) |
| Windows (x64) | NSIS installer (`.exe`) and `.msi` |
| Linux (x64) | `.deb`, `.rpm`, and `.AppImage` |

Prefer building from source? See [Run locally](#run-locally) and [Build installers](#build-installers).

## Run locally

Use Bun 1.4.3, Node.js 24, and Rust (stable via `rustup`). `bun install` provides the Tauri v2 CLI.

On Debian/Ubuntu/Pop!_OS 24.04, install the WebKitGTK and system dependencies first:

```sh
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf libxdo-dev libdbus-1-dev libssl-dev
```

From the repository root, run:

```sh
bun install --frozen-lockfile
bun run start
```

`bun run dev` is an alias for `bun run start`. Both bundle the UI before launching `tauri dev`. Run `bun run check` to typecheck, run Bun tests, run Rust engine tests (`src-tauri/engine`), and produce a production UI bundle.

On first launch, Brrr welcomes you, lets you pick a theme, then asks what to connect. You can skip that step and connect later. A **Getting started** checklist in the sidebar then covers opening a table and running a query. Once you have a saved connection, Brrr opens the dashboard with everything disconnected. Select a connection in the explorer to open it.

## Brrr 0.7 — SQL transactions

PostgreSQL, MySQL/MariaDB and SQLite query tabs start in **Auto-commit**. Ordinary runs keep the previous behavior. A failed script can leave earlier changes in the database.

- **Run in transaction** executes the selection or the full script and commits on success. A failed statement ends the session and discards uncommitted changes.
- Choose **Manual commit** to start a transaction on the next Run. Use Run or Run Current Statement to check changes in the same tab. Other tabs use separate connections. **Commit** saves the transaction and **Rollback** discards it. Both keep the session for temporary tables and the next Run starts a new transaction.
- Switch back to Auto-commit after finishing to free the connection. A manual session uses one connection slot. After five minutes a warning appears even when another tab is active, because open transactions can hold locks. Closing a tab with an open transaction asks what to do. Restoring tabs never restores live sessions.
- The transaction counter includes writes with `RETURNING`, even when the grid shows only the first 500 rows. If Brrr cannot match a count to its statement, the counter shows that the count is unavailable. Rollback clears the result grid. Run the query again before exporting.
- If the app rejects an oversized request before sending it, the transaction stays open. A database execution error or interrupted query ends the manual session, including temporary tables. Verify the database before retrying if a connection drops during commit. Use the buttons for transaction control. The server drivers conservatively reject unsupported SQL, including some comments and semicolons inside strings.
- On MySQL/MariaDB use transactional tables such as InnoDB. Non-transactional writes cannot be undone. Most DDL can implicitly commit and is blocked in managed transactions. Creating a temporary table is allowed, and the temporary table itself survives Rollback.

## Brrr 0.6

### Use a local MCP agent

1. Open Brrr, connect the profiles you want to use and choose **Preferences → MCP Server**. Enable MCP for this desktop session.
2. Click **Copy MCP configuration**. For clients with a different config format, use the absolute executable path from the copied config and a single argument, `mcp`. Keep the desktop running.
3. Start the client, match the pairing code in the server instructions and Brrr, then approve within two minutes. Give each allowed profile a public alias. The agent receives an opaque connection ID. Pair again after reconnecting, editing a profile, revoking access or restarting the client.
4. Start with **Schema only**. **Read only** also allows reading rows. **Workspace** separately allows opening tabs. A draft from `open_query` needs manual review and execution. Check its target and every statement before pressing Run.
5. Inspect recent activity in MCP Server, use **Stop all agent queries** or revoke a session. Disabling MCP revokes all sessions. A stop can end the wait before the server finishes, particularly on MongoDB.

Each grant covers **all databases reachable by that profile**. Use a dedicated database account with minimal privileges. The bridge never needs database credentials in the agent config. Schema definitions, comments and results can contain sensitive information and may be sent to the agent's provider. Treat returned content as untrusted. The local transport uses a private Unix socket or a Windows named pipe. No TCP port is required.

| Driver | Discovery | Table browsing | Agent SQL and explain |
| --- | --- | --- | --- |
| SQLite, CSV | Tables and columns | Filtered pages | Single read with a restricted function list |
| PostgreSQL | Tables and columns | Filtered pages | Simple SELECT without function calls in a read-only transaction |
| MySQL, MariaDB | Tables and columns | Filtered pages | Unavailable |
| MongoDB | Databases and collections | Unfiltered pages | Unavailable |

Queries return up to 500 rows, pages up to 1,000. Request a smaller page if a result exceeds 1 MiB. Use `list_connections` first, then `list_databases` and `list_tables`. Supply the connection ID, database, schema and table to `get_table_data`. If the client cannot connect, verify that the installed version includes MCP, open Brrr, enable MCP, and copy the config again.

### Everyday workspace

- **Preferences → Connection safety** sets an environment label and optional read-only access. A Production label adds editor prompts. The label alone does not block writes. Read-only mode blocks writes and transfers into the profile. Query support follows the table above.
- Use **Ctrl/Cmd + Shift + Enter** inside a SQL statement, **Ctrl/Cmd + Shift + T** to reopen a closed tab, and the pin icon beside a tab to pin it.
- Shift-click or use Shift with arrow keys to select a range. Click row numbers to select rows. Paste spreadsheet data into cells on the visible page. Right-click a cell for copy formats, duplicate, JSON editing or selection actions. Right-click a heading to pin, move, hide or fit a column. Undo and redo affect pending edits before review.
- Click the arrow next to a linked value to preview related records and open a filtered tab. The original tab stays open.
- Enable **Restore tables and saved queries** in Preferences. Brrr remembers tab references on normal exit and restores them when you reconnect. It keeps drafts, history, results and filter values out of the saved session.
- Open **What’s New** in Preferences → Updates or the command palette to revisit the offline release notes.

## Workspace

- Open **Brrr** in the title bar to choose a connection. Press **Cmd K** or **Ctrl K** to search tabs, database objects and actions.
- Use **Preferences** to choose Light, Dark or System, adjust the editor and change grid density. Drag the divider above Results to resize the editor.
- **Run** executes the selection or the whole editor. A run with several statements shows each result in its own tab, and single queries show column types under the names. Each result holds up to 500 rows. **Stop** (**⌘ .** or **Ctrl .**) ends a running query on the server, and closing its tab does too. PostgreSQL undoes everything in that run unless it committed in between; on MySQL and SQLite, statements that already finished keep their changes. A MongoDB command can't be stopped, so Brrr only stops waiting for it.
- A table opens with 50 rows; choose 5 to 1,000 per page below the grid. Click a column header to sort the whole table ascending, then descending, then back to primary key order. **Filter** adds conditions that the server applies to the whole table when you press Enter or **Apply**.
- Select a table in Explorer and double-click a cell to stage an edit. Use **Set NULL** and **Delete row** in the toolbar, or right-click a cell. **Review changes** shows the original and proposed values. Confirm to apply them. SQL updates and deletes require a primary key, and MySQL edits require InnoDB. If the primary key and original edited values fail to match exactly one row, Brrr rolls back the batch. A delete compares every value in the row that Brrr can show.
- Choose **Inspector** above the results to see fields or JSON. MongoDB document actions prepare a command in a new tab. Review the command before running it. **Edit document** loads the latest version and saves only if nobody changed the document in the meantime.
- Use **Compare** to save a checkpoint, rerun a query in the same tab, then compare loaded rows by a unique column. Open **Schema diagram** from the command palette to see tables and relationships in the selected schema.

## Manage connections and tables

Right-click an explorer row or use its **…** menu. The command palette also offers actions for the active tab.

- **Close database** closes tabs for that database and clears its cached object list. The database stays in the explorer so you can reopen it. **Disconnect** (also the plug button on a connected host) closes the whole profile and keeps its saved settings. A green dot marks connected hosts. **Edit connection** opens those settings. **Remove connection** forgets the profile and its saved password; the server isn't touched.
- **Folders** group connections, for example staging and production of one project. Click the folder button above the explorer, type a name, then drag connections into it. Drag one to the empty space below the list to take it out. The connection menu also has **Move to**. **Ungroup connections** removes a folder and keeps its connections.
- **Create database** is in the connection menu. PostgreSQL offers an owner, encoding, collation order and character classification; MySQL offers a character set and collation. The SQL preview shows what will run. MongoDB asks for a first collection, because it only keeps databases that have one.
- **Create schema** is in the menu of a PostgreSQL database, with an optional owner. Empty schemas are listed too, and each schema's menu can create a table in it.
- **Drop database** is in the database menu and requires the exact name. It isn't offered for system databases, and it refuses the database a PostgreSQL or MySQL connection signs in through. Servers may also refuse while other clients are connected.
- **Drop schema** is in each PostgreSQL schema's menu and requires the exact name. Only empty schemas can be dropped.
- **Rename database** and **Rename schema** change the real name on a PostgreSQL server. The database a connection signs in through can't be renamed, and the server refuses while other clients are connected. Existing query text, apps and saved connections keep the old name.
- **Edit database** sets a display name that only Brrr uses. PostgreSQL also supports a server connection limit, and MySQL supports a default character set for future tables.
- **Create table** opens a designer in its own tab, with sections for fields, indexes, foreign keys, uniques, checks, triggers, options and a comment. PostgreSQL adds excludes and rules. **SQL preview** shows what will run. PostgreSQL creates everything in one transaction. MySQL can't, so if a trigger fails the table stays and only the triggers are retried.
- **Edit table** opens the same designer for a table that already exists. **Save changes** shows the SQL first and runs only what differs. Anything you delete needs its exact name. PostgreSQL applies everything or nothing. MySQL does too for the table itself, then replaces triggers one by one and puts the old one back if its replacement is refused. Definitions the form can't express, such as an index on an expression, are shown as they are and can be renamed or removed. If someone else changed the table in the meantime, Brrr asks you to reload it. Renames leave existing query text unchanged.
- **Create view** and **Edit view** open a designer in its own tab. Write the query under **Definition** and press **Preview** to see up to 50 rows before you save. **Advanced** holds the owner, check option, security options and comment on PostgreSQL, the column names, check option, algorithm, SQL security and definer on MySQL, and the column names on SQLite. On MongoDB, choose a collection and write the pipeline. **Rename view** works on PostgreSQL and MySQL. **Drop view** requires the exact name.
- PostgreSQL **materialized views** can be created, edited, renamed, dropped and refreshed. PostgreSQL can't change what one runs, so saving a new query drops it and makes it again with its indexes, privileges, comments and owner, in one transaction and after you type its name. A refresh has the same 30-second limit as other operations.
- MongoDB supports creating, renaming and dropping collections. **Drop collection** requires the exact name. The rename command requires permission on the admin database and will not replace an existing collection.

### Data transfer

**Transfer data** copies tables, views and collections from one connection to another, or into an SQL file. Open it from the title bar, the command palette, or the menu of a connection, database, schema or table.

- Choose a **Source** and a **Target**, swap them if you need to, then pick the objects. Each table can get another name, leave out or rename fields, use other types and copy only the rows that match a condition.
- PostgreSQL, MySQL, MariaDB and SQLite copy to each other, with types and simple defaults converted. CSV files can only be a source. MongoDB copies to MongoDB. Views, triggers and checks only come along between databases of one kind.
- **Options** decide what is created. By default Brrr creates what is missing and adds rows to tables that already exist. **Drop what is there first** replaces only what is created again, and needs the exact name of the target. It never asks for a cascade.
- The review lists what happens to each object, what won't be copied, and the SQL. While it runs you see the rows per step, a log, and **Stop**. A table that is stopped or fails gets none of the new rows, unless you turn that option off. Tables that had finished stay. MySQL targets need a transactional engine such as InnoDB, so copies of MyISAM and similar tables use it. A partitioned PostgreSQL table is copied as one ordinary table.
- **Continue after an error** leaves out rows the target refuses and names them in the log.
- **Save profile** keeps a setup to run again, without passwords. PostgreSQL functions and rules aren't copied, so a trigger needs its function on the target.

### Users and privileges

Choose **Users** under a connected PostgreSQL, MySQL, MariaDB or MongoDB server, or in its menu.

- Create, change and drop users and roles: password, host, limits and encryption on MySQL and MariaDB, role options and expiry on PostgreSQL, and roles per database on MongoDB. Dropping needs the exact name.
- **Member of** and **Members** give roles to others. **Server privileges** (MySQL and MariaDB) and **Privileges** show what was given directly, per database, schema or table, and whether it can be given to others. PostgreSQL keeps these per database, so choose one above the list. Privileges on PostgreSQL functions and columns aren't shown.
- **SQL preview** shows what will run, with the password hidden. PostgreSQL applies everything or nothing. The others can't, so if a step fails Brrr says how many worked and keeps the rest for another try.
- An account that may not see other users, as on shared hosting, only sees itself.

### Table maintenance

Open the table menu or search the command palette. These actions target PostgreSQL and MySQL base tables.

- **Duplicate table** creates an empty table with `LIKE` or copies all queryable rows with `CREATE TABLE AS SELECT`. The data copy does not preserve source keys, indexes or constraints. PostgreSQL serial defaults on structure copies can share a sequence with the original.
- **Empty table** deletes every row with `TRUNCATE` after you type the exact name. PostgreSQL can also start automatic numbering over; MySQL always does.
- **Drop table** requires the exact name before execution. No automatic cascade is requested, so the server refuses while other objects depend on the table.
- **Import CSV** appends UTF-8 comma-separated data with a header. Map or skip columns, choose how to treat empty fields and preview up to ten records. Each file is limited to 5 MiB, 5,000 rows and 256 columns, subject to the request size limit. Inserts run in a single transaction. MySQL requires InnoDB.
- **Query history** (Cmd / Ctrl + Shift + H) keeps up to 100 manual runs in memory, including any sensitive values in the text. Search, copy, reopen in a new tab or clear the session. Reopening does not execute the statement.

## Connect a database

Click **+** next to **Explorer**, select an engine, and enter the host, port, username, password, and database under **Enter details**. MongoDB also accepts a login database. The name is optional; Brrr suggests one from the database and host.

Alternatively, choose **Paste a connection string**. Brrr picks the engine from the string. This field displays the complete string, including any credentials.

| Engine | Example connection string |
| --- | --- |
| PostgreSQL | `postgresql://user:password@localhost:5432/mydb` |
| MySQL | `mysql://user:password@localhost:3306/mydb` |
| MongoDB | `mongodb://localhost:27017` |

Click **Test connection**, then **Save & connect**. Click a database in the explorer to list its tables on the **Objects** tab, which always comes first. On PostgreSQL, open a schema. Select a table there to edit or drop it, or double-click to open it. Use **New query** in the title bar to write a query on the selected database. The highlighted database is the one new queries use. PostgreSQL lists non-template databases that allow connections and grant your role CONNECT, with the initial database first. Each tab keeps its own database selection.

### SQLite and CSV files

- **SQLite** — Choose a database file that already exists. You can browse, query and edit rows as in the other SQL engines, look at structure, and design views. Change tables with SQL in the editor; the table designer doesn't cover SQLite yet.
- **CSV** — Choose one file, or a folder to get a table for every `.csv` and `.tsv` file in it. Brrr copies them into a temporary database when you connect, so SQL works on them, including `JOIN` between files. The connection is read-only and never changes your files. **Refresh** in the explorer loads files again after they change. Brrr detects the separator, the header row and numeric columns for each file, and you can set them under **How to read the files**. Codes such as `007` stay text, and empty fields become `NULL`. Files can be UTF-8 or Windows-1252. Loading has to finish within 25 seconds.

### Connection options

These apply to PostgreSQL, MySQL and MongoDB.


- **Connect through SSH** — Enter the SSH host, port, and user. Authenticate with a password or a private key file and optional passphrase. Supply a trusted `SHA256:…` host key fingerprint or use an existing entry in `~/.ssh/known_hosts`. The database address must be reachable from the SSH server.
- **Secure connection** — Turn on verified TLS to require encryption and server identity verification. The server name defaults to the database host, also through SSH. Set **Server name** when the certificate is issued for another name, for example when you connect by IP address. Provide a PEM CA file for a private trust root and a client certificate and key for mutual TLS. SSH and TLS can be combined. For MongoDB, both SSH with TLS and a server name connect to that one server only, not to the rest of its replica set.
- **Limits** — Set the connection timeout (1–30 seconds) and pool limit (1–100 connections).

Brrr stores connection secrets in the OS keyring (`keyring` crate via Secret Service on Linux, Keychain on macOS, and Credential Manager on Windows) when available. Otherwise the settings last for the session. Profile names, driver types and folder names are stored locally in `connections.json` (`0600`). Keep referenced keys and certificates at their original paths.

## Work with data

- **SQL** — Press **Cmd + Enter** on macOS or **Ctrl + Enter** on Windows and Linux to run the selection or the entire editor. Auto-commit uses a separate SQL session for each execution. Choose Manual commit to keep the session across runs.
- **Completion** — The SQL editor suggests keywords, tables, and the columns of tables your statement mentions. Type a table name or alias and a dot to see only its columns. Press **Tab** or **Enter** to accept. Names that need quotes get them. Use **Refresh** in the explorer after changing tables with a query.
- **MongoDB** — Select a collection and enter a JSON filter such as `{"status":"active"}` in **Find filter** mode. Switch to **Database command** to run a command such as `{"ping":1}`. Select a document to inspect its JSON, fields or tree.
- **Explorer** — Press **/** outside the editor to filter objects. Select a table or collection to preview its data, then use the arrows below the grid to change pages.
- **Saved queries** — Press **Cmd + S** or **Ctrl + S** to keep a query under a name. It then appears under **Queries** in its database, where you can open, rename or delete it. Opening a query doesn't run it. Saving again updates the same file, and a name that's already taken is only replaced after you confirm. Closing a tab or the app with unsaved text offers **Save**, **Don't save** or **Cancel**. Queries are plain `.sql` files (`.json` for MongoDB) in the `queries` folder of the app data directory, readable only by your user on macOS and Linux. Only text you save is written to disk. Removing a connection deletes its saved queries.
- **Files** — Open SQL and JSON files, or export a query to one, from the editor toolbar. **Export CSV** saves the current grid, including only the visible page of a preview.

SQL queries and MongoDB finds return up to **500 rows or documents** per run, and table tabs show up to 1,000 per page. Database operations have a 30-second timeout.

## Build installers

Run `bun run dist` (or `bun run tauri:build`) on the target OS after `bun install --frozen-lockfile`. The build typechecks and bundles the UI, compiles the Rust Tauri app (`src-tauri/`), and writes packages to `src-tauri/target/release/bundle/`.

| Platform | Package |
| --- | --- |
| macOS | DMG |
| Windows | NSIS installer (.exe) and MSI |
| Linux | Debian package (.deb), RPM (.rpm), and AppImage |

To build all platforms, run [CI](.github/workflows/ci.yml) manually in GitHub Actions or push to `main` / a version tag matching `v*`. Download the artifacts from the workflow run. The workflow builds separate macOS packages for Apple Silicon and Intel.

## Code layout

- [src-tauri/engine/](src-tauri/engine/) is the pure-Rust database engine (`connection.rs`, `ssh.rs`, `server.rs`, `sqlite.rs`, `csv.rs`, `workspace.rs`, `profiles.rs`, `queries.rs`, `types.rs`).
- [src-tauri/src/main.rs](src-tauri/src/main.rs) is the Tauri v2 desktop shell exposing IPC commands for queries, profiles, native dialogs, CSV export, and window actions.
- [ui/](ui/) contains the React workspace, unified 4-level Explorer tree, and CodeMirror editor. Edit `main.tsx`, `app.css`, and `index.html`. Running `bun run start` regenerates the bundles.

## Contributing

Contributions are welcome. Before opening a pull request:

1. Fork the repository and create a branch from `main`.
2. Follow the setup in [Run locally](#run-locally) to install dependencies (`bun install --frozen-lockfile`).
3. Make focused changes and add or update tests for the behavior you touch.
4. Run the checks that CI expects:

   ```sh
   bun run check
   cargo fmt --manifest-path src-tauri/engine/Cargo.toml -- --check
   cargo clippy --manifest-path src-tauri/engine/Cargo.toml --all-targets -- -D warnings
   cargo check --manifest-path src-tauri/Cargo.toml
   ```

   A Husky pre-commit hook also runs `lint`, `typecheck`, `test`, `cargo fmt --check`, and `tauri:test` automatically when you commit. Before pushing, Husky builds the production UI, runs Clippy and checks the Tauri shell. See [testing and coverage](docs/testing.md) for browser setup and database checks.
5. If you changed UI or connection flows, verify manually with `bun run start`.
6. Open a pull request against `main` and fill out the [PR template](.github/pull_request_template.md).
