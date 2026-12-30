# DB Viewer

Explore a local SQLite database from the terminal. Browse rows, inspect table and view definitions, follow declared foreign keys and run read-only SQL. The viewer does not edit database records. Use trusted local files; read-only access is not a sandbox.

## Run from source

Tested on Apple Silicon macOS with Bun 1.3.0 and Python 3.12.3 (SQLite 3.45.1). Requires Bun 1.3+ and Python 3.10+ with SQLite 3.37+ on PATH.

```sh
bun install --frozen-lockfile
bun run start
```

Press **o** to choose a database, or run `bun run start "/path/to/file.sqlite"`. No sample database is included.

| Key | Workspace |
| --- | --- |
| F1 | Browse, filter and inspect records |
| F2 | Inspect columns, keys, indexes and stored SQL |
| F3 | Explore declared relationships and related records |
| F4 | Run a read-only query with Ctrl+Enter |

Press **?** for help, **r** to refresh Data after external changes, and **q** to quit. Use a terminal at least 64 × 18 cells, preferably 100 × 30 or larger. Row search ignores ASCII case only. Optional exports, previews and local browser maps can create files containing data or schema information.
