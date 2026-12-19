# Brrr

Brrr is a desktop database client for **PostgreSQL, MySQL, and MongoDB** on macOS, Windows, and Linux. Browse tables and collections, run queries in separate tabs, inspect SQL column definitions, and export results to CSV.

![Brrr showing the Studio Demo explorer, SQL editor, and customer results](docs/workspace.png)

## Run locally

Use Node.js 24 with npm and Go 1.23 or newer. From the repository root, run

```sh
npm ci
npm start
```

Brrr opens **Studio Demo** with sample customer data. Try **Run query**, switch to **Structure**, or select **orders** in the sidebar. The demo uses fixed results. Connect a database to run your own queries.

## Connect a database

Click **New connection**, choose an engine, name the profile, and enter a connection string. Replace the example values with your own.

| Engine | Example connection string |
| --- | --- |
| PostgreSQL | `postgresql://user:password@localhost:5432/mydb` |
| MySQL | `user:password@tcp(localhost:3306)/mydb` |
| MongoDB | `mongodb://localhost:27017` |

Click **Test connection**, then **Save & connect**. PostgreSQL shows schemas in the database named in the connection string. MySQL and MongoDB let you select a database in the sidebar.

Brrr uses Electron’s `safeStorage` to encrypt saved connection strings when a supported system keyring is available. Otherwise, Brrr keeps the connection string in memory and asks for it again after restart.

## Work with data

- **SQL** — Press **Cmd + Enter** on macOS or **Ctrl + Enter** on Windows and Linux to run the selection or the entire editor. Each execution uses a separate SQL session. Transactions and temporary tables do not carry over between runs.
- **MongoDB** — Select a collection and enter a JSON filter such as `{"status":"active"}` in **Find filter** mode. Switch to **Database command** to run a command such as `{"ping":1}`. Double-click a document to inspect its JSON.
- **Explorer** — Press **/** outside the editor to filter objects. Select a table or collection to preview its data, then use the arrows below the grid to change pages.
- **Files** — Open or save SQL and JSON files from the editor toolbar. **Export CSV** saves the current grid, including only the visible page of a preview.

SQL queries and MongoDB finds return up to **500 rows or documents** per run. Database operations have a 30-second timeout.

## Build installers

Run `npm run dist` on the target OS after `npm ci`. The build bundles the UI, compiles the Go engine, and writes packages to `dist/`.

| Platform | Package |
| --- | --- |
| macOS | DMG |
| Windows | NSIS installer (.exe) |
| Linux | AppImage and Debian package (.deb) |

To build all platforms, run [Build installers](https://github.com/revanp/brrr/actions/workflows/installers.yml) manually in GitHub Actions or push a version tag matching `v*`. Download the artifacts from the workflow run. The workflow builds separate macOS packages for Apple Silicon and Intel.

## Code layout

- [main.go](main.go) handles database connections, schema inspection, and query execution.
- [desktop/](desktop/) launches the Go process and manages Electron windows, profiles, and file exports.
- [ui/](ui/) contains the workspace and CodeMirror editor. Edit `app.js`, `app.css`, and `index.html`. Running `npm start` regenerates the bundles.
