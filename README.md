# DB Viewer — a read-only SQLite browser for the terminal

**DB Viewer** lets you open a local SQLite file, browse records, inspect its schema, visualize foreign keys and run read-only SQL queries. It runs in a terminal on macOS, with keyboard and mouse navigation. No database server, cloud account or upload is required.

Use it when you want to understand an unfamiliar `.db`, `.sqlite` or `.sqlite3` file without editing it. You can start by browsing tables, then follow a relationship from one record to another without writing a `JOIN`.

[Quick start](#quick-start) · [Try a sample database](#try-a-sample-database) · [Keyboard shortcuts](#keyboard-shortcuts) · [Privacy and limits](#privacy-and-limits)

## What can I do with DB Viewer?

| Workspace | What you can do |
| --- | --- |
| **F1 · Data** | Browse tables and views, page through rows, sort, search and filter. Inspect individual values and BLOBs, copy data or export the current page to CSV or JSON. |
| **F2 · Structure** | Inspect columns, declared types, primary and foreign keys, indexes, triggers and stored SQL. Read a view's definition and see which objects SQLite reports while preparing it. |
| **F3 · Relationships** | Explore a foreign-key diagram in the terminal or open an optional local browser map. Select a table, inspect column mappings and follow related records where a reliable match is available. |
| **F4 · SQL** | Write and cancel read-only queries, browse results and distinguish SQL `NULL` from empty text. |

### How do I see which tables are connected?

Press **F3** and select a table. Arrows point from the table declaring a foreign key to the table it references. For example:

```text
order_items.order_id  ───→  orders.id
                            orders.customer_id  ───→  customers.id
```

With `orders` selected, `order_items` is **IN** (it references `orders`) and `customers` is **OUT** (`orders` references it). **SELF** means a table references itself. Press **i** in the map overview for an explanation.

The diagram uses declared foreign keys, not guesses based on column names. A view reading a table is a different kind of connection. Use **F2 → v** for its stored SQL or **F2 → s** for SQLite-reported reads, which may be indirect or incomplete.

## Quick start

The current public distribution runs **from source**. Tested on Apple Silicon macOS with Bun 1.3.0, Python 3.12.3 and SQLite 3.45.1. Other platforms are not yet qualified.

You need [Bun](https://bun.sh/) 1.3+ and [Python](https://www.python.org/) 3.10+ with SQLite 3.37+ on your `PATH`. To check the SQLite version used by Python:

```sh
python3 -c 'import sqlite3; print(sqlite3.sqlite_version)'
```

Get the public source and launch the viewer:

```sh
git clone https://github.com/nishantattrey07/dbviewer.git
cd dbviewer
bun install --frozen-lockfile
bun run start
```

Press **o**, enter the path to an existing SQLite file and press **Enter**. Or, from the project directory, pass the path directly:

```sh
bun run start "/path/to/my database.sqlite"
```

The start command builds the interface, then launches the compiled JavaScript. Bun runs the terminal UI; a separate Python worker handles SQLite. You do not need the `sqlite3` command-line tool.

## Try a sample database

This optional example creates a **new temporary database** using Python, separate from your own files. Run it from the project directory after installing dependencies. The setup writes the sample; DB Viewer opens it read-only.

```sh
sample_dir=$(mktemp -d) && python3 - "$sample_dir/shop.sqlite" <<'PY'
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    db.executescript("""
        CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT);
        CREATE TABLE orders(id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id));
        CREATE TABLE order_items(id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES orders(id), item TEXT);
        INSERT INTO customers VALUES (1, 'Alex');
        INSERT INTO orders VALUES (101, 1);
        INSERT INTO order_items VALUES (1, 101, 'Tea'), (2, 101, 'Bread');
    """)
PY
bun run start "$sample_dir/shop.sqlite"
```

In **F3**, select `orders` to see the two relationships above. In **F4**, run this query with **Ctrl+Enter** to see the same records joined together:

```sql
SELECT c.name, o.id AS order_id, i.item
FROM customers AS c
JOIN orders AS o ON o.customer_id = c.id
JOIN order_items AS i ON i.order_id = o.id
ORDER BY i.id;
```

You should see two rows for Alex's order `101`: Tea and Bread.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `o` | Open a database |
| `F1`–`F4` or `[` / `]` | Select a workspace or cycle between workspaces |
| `/` | Find a table in the list |
| `g` / `s` / `t` | In Data: search rows, sort, or open filters and export |
| `r` | Refresh Data after an external change |
| `B` | Open the local browser map from the Relationships map overview |
| `Ctrl+Enter` | Run the SQL query |
| `?` | Show contextual help |
| `q` | Quit when not editing text |

Use a terminal at least 64 columns × 18 rows. For comfortable browsing, try 100 × 30 or larger. On a Mac, you may need **Fn** with the function keys.

## Privacy and limits

- **Read-only, not a sandbox.** The worker opens SQLite in read-only mode and applies query restrictions. Use trusted local files. DB Viewer is not a database editor or migration tool.
- **Local output.** Exports, clipboard actions, previews and browser maps can expose data or schema names outside the terminal. Review them before sharing.
- **Bounded results.** Data pages contain up to 100 rows. CSV and JSON export cover the current page, not an entire database. SQL results are limited to 1,000 rows and additional size limits apply. A small result can still require substantial work in SQLite.
- **Search.** Case-insensitive row search follows SQLite's default ASCII behavior; `Ö` and `ö` are distinct.

Found a problem? [Open an issue](https://github.com/nishantattrey07/dbviewer/issues) with your macOS, Bun and Python versions, terminal size and steps to reproduce it. Please use synthetic examples instead of posting private databases, records or screenshots.
