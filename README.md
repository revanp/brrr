# Brrr

Brrr is a desktop database client for **PostgreSQL, MySQL, and MongoDB** on macOS, Windows, and Linux. Browse tables and collections, run queries in separate tabs, inspect SQL column definitions, and export results to CSV.

![Brrr showing the Studio Demo explorer, SQL editor, and customer results](docs/workspace.png)

## Run locally

Use Bun 1.4.3, Node.js 24 (for Electron tooling), and Go 1.23 or newer. From the repository root, run

```sh
bun install --frozen-lockfile
bun run start
```

`bun run dev` is an alias for `bun run start`. Both compile the Go backend before launching Electron. Check `go version` in the same terminal if the backend build fails.

Brrr opens **Studio Demo** with sample customer data. Try **Run**, switch to **Structure**, or select **orders** in the sidebar. The demo uses fixed results. Connect a database to run your own queries.

## Workspace

- Open **Brrr** in the title bar to choose a connection. Press **⌘ K** or **Ctrl K** to search tabs, database objects and actions.
- Use **Preferences** to choose Light, Dark or System, adjust the editor and change grid density. Drag the divider above Results to resize the editor.
- Select a table in Explorer and double-click a cell to stage an edit. **Review changes** shows the original and proposed values. Confirm to apply them. Demo edits last for the session. SQL updates require a primary key, and MySQL edits require InnoDB. If the primary key and original edited values fail to match exactly one row, Brrr rolls back the batch.
- Open the inspector in the top right to see fields or JSON. MongoDB document actions prepare a command in a new tab. Review the command before running it.
- Use **Compare** to save a checkpoint, rerun a query in the same tab, then compare loaded rows by a unique column. Open **Schema diagram** from the command palette to see tables and relationships in the selected schema.

## Manage connections and tables

Right-click an explorer row or use its **…** menu. The command palette also offers actions for the active tab.

- **Close database** closes tabs for that database and clears its cached object list. The database stays in the explorer so you can reopen it. **Close connection** disconnects the whole profile and keeps its saved settings. **Edit connection** opens those settings.
- **Edit database** sets a local display name. PostgreSQL also supports a server connection limit, and MySQL supports a default character set for future tables.
- **Create table** supports column types, required fields and primary keys. **Edit table** can rename a table, add a column or rename a column. Review the generated SQL before applying it. Renames leave existing query text unchanged.
- MongoDB supports creating and renaming collections. The rename command requires permission on the admin database and will not replace an existing collection.

### Table maintenance

Open the table menu or search the command palette. These actions target PostgreSQL and MySQL base tables. Studio Demo simulates schema operations in memory and does not enforce database constraints.

- **Duplicate table** creates an empty table with `LIKE` or copies all queryable rows with `CREATE TABLE AS SELECT`. The data copy does not preserve source keys, indexes or constraints. PostgreSQL serial defaults on structure copies can share a sequence with the original.
- **Indexes** lists definitions and supports creating ordered multi-column indexes, including unique indexes. **Foreign keys** lists outgoing references and adds single-column relationships within the same schema.
- **Drop table**, **Drop column** and removal of an index or foreign key require the exact name before execution. Check the target and dependencies in the SQL preview. No automatic cascade is requested.
- **Import CSV** appends UTF-8 comma-separated data with a header. Map or skip columns, choose how to treat empty fields and preview up to ten records. Each file is limited to 5 MiB, 5,000 rows and 256 columns, subject to the request size limit. Inserts run in a single transaction. MySQL requires InnoDB.
- **Query history** (⌘ / Ctrl + Shift + H) keeps up to 100 manual runs in memory, including any sensitive values in the text. Search, copy, reopen in a new tab or clear the session. Reopening does not execute the statement.

## Connect a database

Click **+** next to **Connections**, select an engine, and name the profile. Enter the host, port, username, password, and database in **Host & credentials**. MongoDB also accepts an authentication database.

Alternatively, select **Connection string**. This field displays the complete string, including any credentials.

| Engine | Example connection string |
| --- | --- |
| PostgreSQL | `postgresql://user:password@localhost:5432/mydb` |
| MySQL | `user:password@tcp(localhost:3306)/mydb` |
| MongoDB | `mongodb://localhost:27017` |

Click **Test connection**, then **Save & connect**. Select a database in the sidebar. PostgreSQL lists non-template databases that allow connections and grant your role CONNECT, with the initial database first. Each tab keeps its own database selection.

### Connection options

- **SSH tunnel** — Enter the SSH host, port, and user. Authenticate with a password or a private key file and optional passphrase. Supply a trusted `SHA256:…` host key fingerprint or use an existing entry in `~/.ssh/known_hosts`. The database address must be reachable from the SSH server.
- **SSL / TLS** — Choose verified TLS to require encryption and server identity verification. The server name defaults to the database host. Provide a PEM CA file for a private trust root and a client certificate and key for mutual TLS. SSH and TLS can be combined.
- **Advanced** — Set the connection timeout (1–30 seconds) and pool limit (1–100 connections).

Brrr encrypts connection settings with Electron’s `safeStorage` when a supported system keyring is available. Otherwise the settings last for the session. Profile names and driver types are stored locally. Keep referenced keys and certificates at their original paths.

## Work with data

- **SQL** — Press **Cmd + Enter** on macOS or **Ctrl + Enter** on Windows and Linux to run the selection or the entire editor. Each execution uses a separate SQL session. Transactions and temporary tables do not carry over between runs.
- **MongoDB** — Select a collection and enter a JSON filter such as `{"status":"active"}` in **Find filter** mode. Switch to **Database command** to run a command such as `{"ping":1}`. Select a document to inspect its JSON, fields or tree.
- **Explorer** — Press **/** outside the editor to filter objects. Select a table or collection to preview its data, then use the arrows below the grid to change pages.
- **Files** — Open or save SQL and JSON files from the editor toolbar. **Export CSV** saves the current grid, including only the visible page of a preview.

SQL queries and MongoDB finds return up to **500 rows or documents** per run. Database operations have a 30-second timeout.

## Build installers

Run `bun run dist` on the target OS after `bun install --frozen-lockfile`. The build bundles the UI, compiles the Go engine, and writes packages to `dist/`.

| Platform | Package |
| --- | --- |
| macOS | DMG |
| Windows | NSIS installer (.exe) |
| Linux | AppImage and Debian package (.deb) |

To build all platforms, run [Build installers](https://github.com/revanp/brrr/actions/workflows/installers.yml) manually in GitHub Actions or push a version tag matching `v*`. Download the artifacts from the workflow run. The workflow builds separate macOS packages for Apple Silicon and Intel.

## Code layout

- [workspace.go](workspace.go) plans transactional SQL edits and loads schema diagrams.
- [main.go](main.go) handles database connections, schema inspection, and query execution.
- [desktop/](desktop/) launches the Go process and manages Electron windows, profiles, and file exports.
- [ui/](ui/) contains the React workspace and CodeMirror editor. Edit `main.tsx`, `app.css`, and `index.html`. Running `bun run start` regenerates the bundles.
