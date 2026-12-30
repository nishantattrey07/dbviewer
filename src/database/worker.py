"""Owned SQLite bridge. Application state/layout remain in TypeScript."""

import re, sys, json, sqlite3, pathlib, base64, math, codecs, uuid

DB = None
CACHE = None
CACHE_VERSION = None
FILE_PATH = None
FILE_ID = None
SESSION = None
READ_STATE = None
PAGE_BYTES = 2 * 1024 * 1024
ROW_PREVIEW_BYTES = 19500
FRAME_BYTES = 16 * 1024 * 1024


def packed(value):
    return json.dumps(value, ensure_ascii=True, separators=(",", ":"))


def file_id(path):
    info = path.stat()
    return f"{info.st_dev}:{info.st_ino}"


def verify_open_path(path, expected, replaced):
    if file_id(path) != expected:
        raise ValueError("Database file replaced; refresh")
    if replaced:
        try:
            wal_size = pathlib.Path(str(path) + "-wal").stat().st_size
        except FileNotFoundError:
            return
        if wal_size:
            raise ValueError("Database file replaced with an active WAL; checkpoint before refresh")


def read_state():
    # schema_version pins the SQLite read transaction before data_version is read.
    schema = DB.execute("PRAGMA schema_version").fetchone()[0]
    data = DB.execute("PRAGMA data_version").fetchone()[0]
    if file_id(FILE_PATH) != FILE_ID:
        raise ValueError("Database file replaced; refresh")
    return {"catalogId": f"{FILE_ID}:{schema}", "revision": f"{SESSION}:{schema}:{data}"}


def objects():
    global CACHE, CACHE_VERSION
    version = READ_STATE["catalogId"]
    if CACHE is None or CACHE_VERSION != version:
        items = extract_objects()
        if len(packed(items)) > 8 * 1024 * 1024:
            raise ValueError("Catalog exceeds 8 MiB metadata limit")
        CACHE, CACHE_VERSION = items, version
    return CACHE


INTERNAL = False
ALLOWED = {
    sqlite3.SQLITE_SELECT,
    sqlite3.SQLITE_READ,
    sqlite3.SQLITE_FUNCTION,
    sqlite3.SQLITE_RECURSIVE,
}
READ_PRAGMAS = {
    "table_xinfo",
    "table_info",
    "foreign_key_list",
    "index_list",
    "index_xinfo",
    "table_list",
    "schema_version",
    "data_version",
}


def authorize(action, a, b, database, trigger):
    if INTERNAL and action == sqlite3.SQLITE_TRANSACTION:
        return sqlite3.SQLITE_OK
    if action == sqlite3.SQLITE_PRAGMA:
        return (
            sqlite3.SQLITE_OK
            if (a or "").lower() in READ_PRAGMAS
            and (
                (a or "").lower() not in {"schema_version", "data_version"} or b is None
            )
            else sqlite3.SQLITE_DENY
        )
    if action == sqlite3.SQLITE_FUNCTION and (b or "").lower() in {
        "load_extension",
        "writefile",
        "readfile",
    }:
        return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_OK if action in ALLOWED else sqlite3.SQLITE_DENY


def quote(s):
    return '"' + s.replace('"', '""') + '"'


class InvalidText(bytes):
    """A TEXT result that SQLite could not supply as valid UTF-8."""


def data_text(raw):
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return InvalidText(raw)


def invalid_text(length, encoding):
    # No complete text is available. Use the same fail-closed boundary as
    # partial cells for export, clipboard, external preview and key handling.
    return dict(kind="text", value="[Invalid " + encoding + " text]", bytes=length,
                invalidEncoding=True, encoding=encoding, truncated=True)


def encode(v, cap=4096):
    if isinstance(v, InvalidText):
        return invalid_text(len(v), "UTF-8")
    if v is None:
        return {"kind": "null"}
    if isinstance(v, int):
        return {"kind": "integer", "value": str(v)}
    if isinstance(v, float):
        return {"kind": "real", "value": str(v) if not math.isfinite(v) else v}
    if isinstance(v, bytes):
        return {
            "kind": "blob",
            "value": base64.b64encode(v[:cap]).decode(),
            "bytes": len(v),
            "truncated": len(v) > cap,
        }
    raw = v.encode("utf-8", errors="replace")
    return {
        "kind": "text",
        "value": raw[:cap].decode("utf-8", errors="ignore"),
        "bytes": len(raw),
        "truncated": len(raw) > cap,
    }


def decode(v):
    if v["kind"] == "null":
        return None
    if v["kind"] == "integer":
        return int(v["value"])
    if v["kind"] == "real":
        return float(v["value"])
    if v["kind"] == "blob":
        return base64.b64decode(v["value"])
    return v["value"]


def query(sql, params=(), limit=1000, cap=4096):
    # The response budget alone cannot stop SQLite materializing a huge value.
    # Bound individual SQL values/records where supported, not the Data reader.
    previous = None
    if hasattr(DB, "setlimit"):
        previous = DB.getlimit(sqlite3.SQLITE_LIMIT_LENGTH)
        DB.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, min(previous, 8 * 1024 * 1024))
    try:
        return query_rows(sql, params, limit, cap)
    except sqlite3.DataError as error:
        if getattr(error, "sqlite_errorcode", None) == getattr(sqlite3, "SQLITE_TOOBIG", 18):
            raise ValueError("SQL value or record too large; select smaller fields or use substr()") from error
        raise
    finally:
        if previous is not None:
            DB.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, previous)


def query_rows(sql, params, limit, cap):
    cursor = DB.execute(
        sql, params
    )  # execute rejects multiple statements using SQLite's parser
    columns = [c[0] for c in cursor.description or []]
    rows, used, truncated = [], 0, False
    try:
        for row in cursor:
            if len(rows) >= limit:
                truncated = True
                break
            values, size = [], 2
            for cell in row:
                value = encode(cell, cap)
                size += len(packed(value)) + 1
                if used + size > 8 * 1024 * 1024:
                    truncated = True
                    break
                values.append(value)
            if truncated:
                break
            rows.append(values)
            used += size
        return {"columns": columns, "rows": rows, "truncated": truncated}
    finally:
        cursor.close()


def identifier_key(name):
    # SQLite folds ASCII letters only.
    return name.translate(str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz"))


def primary_columns(item):
    return [c for c in sorted(item["columns"], key=lambda c: c["pk"]) if c["pk"]]


def valid_locator(item, names, values):
    if not names or len(names) != len(values) or any(
        v["kind"] == "null" or v.get("truncated") for v in values
    ):
        return False
    # A complete, non-NULL PK tuple is unique even on an ordinary rowid table.
    # The browsing strategy must work for *all* rows and is more conservative.
    return (item["rowid"] is not None and names == [item["rowid"]]) or (
        item["kind"] != "view" and names == [c["name"] for c in primary_columns(item)]
    )


def comparison_matches(rows, collation):
    if not isinstance(collation, str):
        return False
    comparisons = [r[5] for r in rows if len(r) >= 6 and r[1] == "Eq"]
    if len(comparisons) != 1 or not isinstance(comparisons[0], str):
        return False
    name, sep, encoding = comparisons[0].rpartition("-")
    return bool(sep and encoding.upper() in {"8", "16LE", "16BE"}
                and identifier_key(name) == identifier_key(collation))


def verify_fk(fk, parent, child):
    if not parent or parent.get("diagnostic") or parent["kind"] != "table":
        return "Parent table unavailable"
    columns = {identifier_key(c["name"]): c["name"] for c in parent["columns"]}
    if any(identifier_key(k) not in {identifier_key(c["name"]) for c in child["columns"]} for k in fk["from"]):
        return "Missing child column"
    pk = [c["name"] for c in sorted(parent["columns"], key=lambda c: c["pk"]) if c["pk"]]
    implicit = all(k is None for k in fk["to"])
    if implicit:
        fk["implicitParentKey"] = True
    target = pk if implicit else [columns.get(identifier_key(k or "")) for k in fk["to"]]
    if len(target) != len(fk["from"]) or any(k is None for k in target):
        return "Parent columns missing or key arity differs"
    if not implicit and fk["to"] != target:
        fk["declaredTo"] = fk["to"]
    fk["to"] = target
    if any(len(set(map(identifier_key, terms))) != len(terms) for terms in (fk["from"], target)):
        return "Repeated key column; traversal unverified"
    if implicit:
        # SQLite probes the primary index with its own collating sequences.
        # These can differ from the parent columns' declared defaults.
        primary_index = next((i for i in parent["indexes"] if i["origin"] == "pk"), None)
        if primary_index:
            key_fields = [r for r in primary_index["columns"] if r[5]]
            if [r[2] for r in key_fields] != target or any(
                not isinstance(r[4], str) or r[4].upper() not in {"BINARY", "NOCASE", "RTRIM"}
                for r in key_fields
            ):
                return "Primary key comparison unavailable"
            fk["keyCollations"] = [r[4] for r in key_fields]
        return None
    if (target == pk and len(pk) == 1 and not any(i["origin"] == "pk" for i in parent["indexes"])):
        return None
    for idx in parent["indexes"]:
        keys = [r for r in idx["columns"] if r[5]]
        if not idx["unique"] or idx["partial"] or any(r[1] < 0 for r in keys):
            continue
        if sorted(r[2] for r in keys) != sorted(target):
            continue
        # SQLite's comparison instruction names the column's declared collation.
        # Unknown instruction formats or unavailable collations fail closed.
        for _, _, name, _, coll, _ in keys:
            sql = "EXPLAIN SELECT p." + quote(name) + " = ? FROM " + quote(parent["name"]) + " AS p"
            try:
                if not comparison_matches(DB.execute(sql, (None,)), coll):
                    break
            except sqlite3.Error:
                break
        else:
            return None
    return "No verified eligible unique parent key"


def combine(terms, operator):
    # A balanced expression avoids the SQLite nesting limit on wide schemas.
    while len(terms) > 1:
        terms = [f"({terms[i]} {operator} {terms[i+1]})" if i+1 < len(terms) else terms[i]
                 for i in range(0, len(terms), 2)]
    return terms[0]


def projection(column, cap):
    q = quote(column)
    binary = "CAST(" + q + " AS BLOB)"
    return [f"typeof({q})", f"length({binary})",
            f"CASE WHEN typeof({q}) IN ('text','blob') THEN substr({binary},1,{cap}) ELSE {q} END"]


def preview_cursor(item, columns, cap, tail, bindings, keys=()):
    # A stored column is stable within this transaction. A flattened view
    # expression (including an entire virtual-table column) need not be.
    fields = [expr for c in columns for expr in projection(c, cap)]
    if item["kind"] not in ("view", "virtual"):
        return DB.execute("SELECT " + ",".join([*fields, *keys]) + tail, bindings)

    # SQLite flattening rules 13/14: two LIMITs and an inner OFFSET. Keep
    # predicates, collations, ordering and the row window INSIDE. Only the
    # outer consumer repeats reads, from the same yielded register. Reject
    # unknown or materialized plans rather than buffering raw page values.
    aliases = [f"__dbv_key{i}" for i in range(len(keys))]
    while set(map(identifier_key, columns)).intersection(aliases):
        aliases = ["_" + name for name in aliases]
    outputs = [quote(c) for c in columns]
    outputs.extend(f"{expr} AS {quote(name)}" for expr, name in zip(keys, aliases))
    inner = "SELECT " + ",".join(outputs) + tail
    outer = ",".join([*fields, *(quote(name) for name in aliases)])
    sql = f"SELECT {outer} FROM ({inner}) AS dbv_window LIMIT -1"
    plan = DB.execute("EXPLAIN QUERY PLAN " + sql, bindings)
    if not any(parent == 0 and detail == "CO-ROUTINE dbv_window"
               for _, parent, _, detail in plan):
        raise ValueError("Safe streaming preview unavailable for this SQLite plan")
    return DB.execute(sql, bindings)


def projected_value(kind, length, data):
    if kind not in ("text", "blob"):
        return encode(data)
    if length == 0:
        data = b""
    complete = len(data) == length
    if kind == "blob":
        value = base64.b64encode(data).decode()
    else:
        try:
            value = codecs.getincrementaldecoder(ENCODING)().decode(data, final=complete)
        except UnicodeDecodeError:
            return invalid_text(length, ENCODING)
    result = {"kind": kind, "value": value, "bytes": length, "truncated": not complete}
    if kind == "text" and ENCODING != "UTF-8":
        result["encoding"] = ENCODING
    return result


def catalog(items):
    return {"objects": [i for i in items if i["kind"] not in ("internal", "shadow")],
            "internalObjects": [i for i in items if i["kind"] in ("internal", "shadow")]}


def object_metadata(name, kind, sql, flags):
    cols = [
        dict(
            zip(["cid", "name", "type", "notnull", "default", "pk", "hidden"], row)
        )
        for row in DB.execute("PRAGMA table_xinfo(" + quote(name) + ")")
    ]
    indexes = []
    for row in DB.execute("PRAGMA index_list(" + quote(name) + ")"):
        indexes.append(
            {
                "name": row[1],
                "unique": bool(row[2]),
                "origin": row[3],
                "partial": bool(row[4]),
                "sql": next(
                    iter(
                        DB.execute(
                            "SELECT sql FROM sqlite_schema WHERE name=?", (row[1],)
                        )
                    ),
                    [None],
                )[0],
                "columns": [
                    list(x)
                    for x in DB.execute("PRAGMA index_xinfo(" + quote(row[1]) + ")")
                ],
            }
        )
    grouped = {}
    for row in sorted(
        DB.execute("PRAGMA foreign_key_list(" + quote(name) + ")"),
        key=lambda r: (r[0], r[1]),
    ):
        fk = grouped.setdefault(
            row[0],
            {
                "id": row[0],
                "child": name,
                "parent": row[2],
                "from": [],
                "to": [],
                "onUpdate": row[5],
                "onDelete": row[6],
                "match": row[7],
            },
        )
        fk["from"].append(row[3])
        fk["to"].append(row[4])
    rowid = next(
        (
            a
            for a in ["_rowid_", "rowid", "oid"]
            if a.lower() not in {c["name"].lower() for c in cols}
        ),
        None,
    )
    without = bool(flags.get(name, [None] * 5)[4])
    if kind != "table" or without:
        rowid = None
    return {
            "name": name,
            "kind": "internal" if name.startswith("sqlite_") else flags[name][2],
            "sql": sql,
            "columns": cols,
            "indexes": indexes,
            "foreignKeys": list(grouped.values()),
            "rowid": rowid,
            "withoutRowid": without,
            "strict": bool(flags[name][5]),
        }


def local_resolution_error(kind, error):
    # At metadata resolution only. Never downgrade lock, I/O, AUTH, CORRUPT
    # or unknown failures just because they occurred while iterating objects.
    if getattr(error, "sqlite_errorcode", 1) != 1:  # SQLITE_ERROR; codes exposed on Python 3.11+
        return False
    message = str(error).lower()
    if kind == "virtual":
        return message.startswith(("no such module:", "vtable constructor failed:"))
    if kind != "view":
        return False
    if re.fullmatch(r"[0-9]+(?:st|nd|rd|th) (?:order|group) by term out of range - should be between 1 and [0-9]+", message):
        return True
    return message.startswith((
        "no such table:", "no such index:", "no such column:", "no such function:", "no such module:",
        "no such collation sequence:", "ambiguous column name:", "wrong number of arguments to function ",
        "vtable constructor failed:", "unsafe use of ",
    )) or (message.startswith("view ") and message.endswith(" is circularly defined")) or (
           message.startswith("selects to the left and right of ") and
           message.endswith(" do not have the same number of result columns"))


def extract_objects():
    items = []
    flags = {}
    for r in DB.execute("PRAGMA table_list"):
        if r[0] == "main":
            flags[r[1]] = r
            if len(flags) > 10000:
                raise ValueError("Catalog exceeds 10000 objects")
    triggers = {}
    trigger_bytes = 0
    for table, name, sql in DB.execute("SELECT tbl_name,name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name"):
        record = {"name": name, "sql": sql}
        trigger_bytes += len(packed(record)) + 1
        if trigger_bytes > 8 * 1024 * 1024:
            raise ValueError("Catalog exceeds 8 MiB metadata limit")
        triggers.setdefault(identifier_key(table), []).append(record)
    used = 2
    for name, kind, sql in DB.execute(
        "SELECT name,type,sql FROM sqlite_schema WHERE type IN ('table','view') UNION ALL SELECT 'sqlite_schema','table',NULL ORDER BY name"
    ):
        try:
            items.append(object_metadata(name, kind, sql, flags))
        except sqlite3.OperationalError as error:
            if not local_resolution_error(flags[name][2], error):
                raise
            items.append(dict(name=name, kind=flags[name][2], sql=sql, diagnostic=str(error),
                              columns=[], indexes=[], foreignKeys=[], rowid=None,
                              withoutRowid=bool(flags[name][4]), strict=bool(flags[name][5])))
        items[-1]["triggers"] = triggers.pop(identifier_key(name), [])
        used += len(packed(items[-1])) + 1
        if used > 8 * 1024 * 1024:
            raise ValueError("Catalog exceeds 8 MiB metadata limit")
    by_name = {identifier_key(item["name"]): item for item in items}
    for item in items:
        for fk in item["foreignKeys"]:
            parent = by_name.get(identifier_key(fk["parent"]))
            if parent and fk["parent"] != parent["name"]:
                fk["declaredParent"] = fk["parent"]
                fk["parent"] = parent["name"]
            reason = verify_fk(fk, parent, item)
            fk["resolved"] = reason is None
            fk["reason"] = reason
    return items


def handle(req):
    global DB, ENCODING, CACHE, CACHE_VERSION, FILE_PATH, FILE_ID, SESSION, READ_STATE
    op = req["op"]
    if op == "open":
        if DB:
            DB.close()
            DB = None
        if sqlite3.sqlite_version_info < (3, 37, 0):
            raise ValueError("SQLite 3.37+ required for reliable table metadata")
        path = pathlib.Path(req["path"]).expanduser().resolve(strict=True)
        if not path.is_file():
            raise ValueError("Select a SQLite file, not a directory")
        before = req.get("expectedFileId") or file_id(path)
        verify_open_path(path, before, req.get("replaced"))
        DB = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.25)
        verify_open_path(path, before, req.get("replaced"))
        DB.execute("PRAGMA trusted_schema=OFF")
        if DB.execute("PRAGMA trusted_schema").fetchone() != (0,):
            raise ValueError("Unable to disable trusted schema")
        DB.execute("PRAGMA query_only=ON")
        if hasattr(DB, "enable_load_extension"):
            DB.enable_load_extension(False)
        ENCODING = DB.execute("PRAGMA encoding").fetchone()[0]
        verify_open_path(path, before, req.get("replaced"))
        FILE_PATH, FILE_ID, SESSION = path, before, uuid.uuid4().hex
        CACHE = CACHE_VERSION = None
        if hasattr(DB,"setlimit"):
            DB.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 64 * 1024 * 1024)
        DB.execute("BEGIN")
        READ_STATE = read_state()
        DB.set_authorizer(authorize)
        return {
            "fileId": FILE_ID, **READ_STATE,
            "path": str(path),
            "sqlite": sqlite3.sqlite_version, "trustedSchema": False,
            **catalog(objects()),
        }
    if DB is None:
        raise ValueError("No database open")
    if op == "verifyPage":
        # The transaction dispatcher has already matched both required tokens.
        return READ_STATE["revision"]
    if op == "snapshot":
        CACHE = None
        items = objects()
        context = req["context"].copy()
        exists = any(t["name"] == context["table"] for t in items)
        if not exists:
            available = catalog(items)["objects"]
            first = next((i for i in available if not i.get("diagnostic")), next(iter(available), {}))
            context = {
                "table": first.get("name", ""),
                "offset": 0,
                "search": "",
            }
        if context.pop("relation", None):
            context.update(offset=0, boundaries=[])
        current = next((t for t in items if t["name"] == context["table"]), None)
        if current and context.get("sort") not in {
            c["name"] for c in current["columns"]
        }:
            context.pop("sort", None)
            context.pop("desc", None)
        dropped = False
        if current and context.get("filters"):
            valid = {c["name"] for c in current["columns"] if c["hidden"] != 1}
            kept = [f for f in context["filters"] if f["column"] in valid]
            dropped = len(kept) != len(context["filters"])
            context["filters"] = kept
            if dropped:
                context.update(offset=0, boundaries=[])
        page = handle({**context, "op": "page", "positionRevision": req.get("positionRevision")}) if current else None
        if page:
            if page["offset"] != context.get("offset", 0):
                context["boundaries"] = []
            context.update(offset=page["offset"], columnOffset=page.get("columnOffset", 0))
        return {**READ_STATE, **catalog(items), "context": context, "page": page, "exists": exists, "filtersRemoved": dropped}
    if op == "sources":
        name = req["table"]
        if not any(o["name"] == name and o["kind"] == "view" for o in objects()):
            raise ValueError("Select a view to inspect its sources")
        # Observe SQLite's own reads during compilation, including nested views.
        # Delegate every decision to the existing authorizer; never step the view.
        reads = set()
        def observe(action, a, b, database, trigger):
            decision = authorize(action, a, b, database, trigger)
            # COUNT(*) can report a table without a database name. Keep
            # that evidence separate; it does not authorize a main lookup.
            if action == sqlite3.SQLITE_READ and a is not None and database in ("main", None):
                if not (database == "main" and a == name):
                    reads.add((a, database == "main"))
            return decision
        DB.set_authorizer(observe)
        try:
            DB.execute("EXPLAIN SELECT * FROM main." + quote(name) + " LIMIT 0").close()
        finally:
            DB.set_authorizer(authorize)
        return [{"name": table, "schema": "main" if known else None}
                for table, known in sorted(reads)]
    if op == "metadata":
        return catalog(objects())
    if op == "query":
        result = query(
            req["sql"],
            [decode(v) for v in req.get("params", [])],
            min(1000, max(1, req.get("limit", 1000))),
        )
        result.update(READ_STATE)
        return result
    if op == "page":
        allitems = objects()
        item = next((x for x in allitems if x["name"] == req["table"]), None)
        if not item:
            raise ValueError("Table no longer exists")
        if item.get("diagnostic"):
            return dict(**READ_STATE, columns=[], rows=[], identities=[], identityColumns=[], offset=0,
                        stable=False, hasMore=False, truncated=False, diagnostic=item["diagnostic"])
        cols = [c["name"] for c in item["columns"] if c["hidden"] != 1]
        start = min(max(0, int(req.get("columnOffset", 0))), max(0, len(cols)-1))
        start -= start % 32
        visible = cols[start:start+32]
        pk = primary_columns(item)
        integer_alias = (len(pk) == 1 and pk[0]["type"].upper() == "INTEGER"
                         and item["kind"] == "table"
                         and not any(idx["origin"] == "pk" for idx in item["indexes"]))
        if item["rowid"]:
            identity = [item["rowid"]]
        elif item["withoutRowid"] or integer_alias or all(c["notnull"] for c in pk):
            identity = [c["name"] for c in pk]
        else:
            identity = []
        where, params = filter_terms(req.get("filters", []), cols)
        for c, v in req.get("where", []):
            if c not in cols:
                raise ValueError("Unknown filter column")
            if v.get("truncated"):
                raise ValueError("Cannot filter using a truncated value")
            where.append(quote(c) + " IS ?")
            params.append(decode(v))
        relation = req.get("relation")
        if relation:
            child = next(x for x in allitems if x["name"] == relation["child"])
            fk = next(x for x in child["foreignKeys"] if x["id"] == relation["id"])
            if not fk["resolved"]:
                raise ValueError("Unresolved foreign key")
            forward = (
                relation.get("forward", True)
                and item["name"] == fk["parent"]
                and relation["source"] == fk["child"]
            )
            reverse = (
                not relation.get("forward", True)
                and item["name"] == fk["child"]
                and relation["source"] == fk["parent"]
            )
            if not forward and not reverse:
                raise ValueError("Invalid relationship direction")
            source = next(x for x in allitems if x["name"] == relation["source"])
            ids = relation["identity"]
            vals = relation["values"]
            if not valid_locator(source, ids, vals):
                raise ValueError("Reliable source identity unavailable")
            parent_alias = "dst" if forward else "src"
            child_alias = "src" if forward else "dst"
            joins = []
            collations = fk.get("keyCollations", [])
            for i, (p, c) in enumerate(zip(fk["to"], fk["from"])):
                parent_key = parent_alias + "." + quote(p)
                if collations:
                    parent_key += " COLLATE " + quote(collations[i])
                joins.append(parent_key + " = +" + child_alias + "." + quote(c))
            joins += ["src." + quote(c) + " COLLATE BINARY IS ?" for c in ids]
            where.append(
                "EXISTS(SELECT 1 FROM "
                + quote(source["name"])
                + " AS src WHERE "
                + combine(joins, "AND")
                + ")"
            )
            params.extend(decode(v) for v in vals)
        search = req.get("search", "")
        if search:
            terms = ["instr(lower(CAST(" + quote(c) + " AS TEXT)), lower(?)) > 0" for c in cols]
            where.append(combine(terms, "OR"))
            params.extend([search] * len(cols))
        clause = " WHERE " + " AND ".join(where) if where else ""
        sort = req.get("sort")
        if sort is not None and sort not in cols:
            raise ValueError("Unknown sort column")
        # The display sort uses the column collation. Binary identity tie-breakers
        # distinguish keys when a PK index is stricter than its column declaration.
        order = [quote(sort) + (" DESC" if req.get("desc") else " ASC")] if sort is not None else []
        order.extend(quote(c) + " COLLATE BINARY ASC" for c in identity)
        suffix = " ORDER BY " + ",".join(order) if order else ""
        limit = 100
        offset = max(0, int(req.get("offset", 0)))
        if req.get("positionRevision") not in (None, READ_STATE["revision"]):
            offset = 0
        tail = " FROM " + quote(item["name"]) + " AS dst" + clause + suffix + " LIMIT ? OFFSET ?"
        bindings = params + [limit + 1, offset]
        # A locator must cross IPC in full. Discard an oversized key component
        # in SQLite before Python fetches it. The page still contains the row.
        key_columns = []
        for c in identity:
            q = quote(c)
            key_columns.append(f"CASE WHEN typeof({q}) IN ('blob','text') AND length(CAST({q} AS BLOB))>8192 THEN NULL ELSE {q} END")
        # Read exceptional composite keys in a second cursor with the same
        # transaction and total key order, so both SELECTs fit SQLite's limit.
        split_keys = len(visible) * 3 + len(key_columns) > 2000
        cursor = preview_cursor(item, visible, 4096, tail, bindings,
                                () if split_keys else key_columns)
        key_cursor = DB.execute("SELECT " + ",".join(key_columns) + tail, bindings) if split_keys else None
        rows = []
        identities = []
        # Reserve a header independent of the selected column window.
        header = max(len(packed(cols[i:i+32])) for i in range(0,len(cols),32))
        used = header + len(packed(identity)) + 768
        byte_limit = False
        more = False
        for row in cursor:
            if len(rows) >= limit:
                more = True
                break
            values = [projected_value(*row[i*3:i*3+3]) for i in range(len(visible))]
            source_keys = next(key_cursor) if split_keys else row[len(visible)*3:]
            keys = [] if any(v is None or isinstance(v, InvalidText) for v in source_keys) else [encode(v, 4096) for v in source_keys]
            if len(keys) > 32 and len(json.dumps(keys)) > 1024 * 1024:
                keys = []  # This row can be browsed but its identity cannot cross IPC.
            if len(cols) > 32:
                # Membership depends on keys and a fixed row allowance only.
                # Reduce previews until their complete encoded form fits it.
                cap = 4096
                while len(packed(values)) > ROW_PREVIEW_BYTES:
                    cap //= 2
                    values = []
                    for i in range(len(visible)):
                        kind, length, v = row[i*3:i*3+3]
                        if kind in ("blob","text") and v is not None:
                            v = v[:cap]
                        values.append(projected_value(kind,length,v))
                size = ROW_PREVIEW_BYTES + len(packed(keys)) + 4
            else:
                size = len(packed([values, keys])) + 2
            if used + size > 2 * 1024 * 1024:
                if not rows:
                    raise ValueError("Record identity exceeds the page budget")
                byte_limit = True
                break
            used += size
            rows.append(values)
            identities.append(keys)
        cursor.close()
        if key_cursor:
            key_cursor.close()
        if offset and not rows:
            return handle({**req, "offset": 0})
        return {
            **READ_STATE,
            "columns": visible,
            "columnOffset": start,
            "totalColumns": len(cols),
            "rows": rows,
            "identities": identities,
            "identityColumns": identity,
            "offset": offset,
            "hasMore": more or byte_limit,
            "stable": bool(identity),
            "truncated": byte_limit,
        }
    if op == "value":
        table = req["table"]
        column = req["column"]
        identity = req["identity"]
        values = req["values"]
        item = next((x for x in objects() if x["name"] == table), None)
        if not item or column not in [c["name"] for c in item["columns"]]:
            raise ValueError("Column no longer exists")
        if not valid_locator(item, identity, values):
            raise ValueError("Reliable row identity unavailable")
        # Bounded extraction rather than loading a whole document/BLOB into worker memory.
        cursor = preview_cursor(
            item, [column], 1048576, " FROM " + quote(table)
            + " WHERE "
            + combine([quote(c) + " COLLATE BINARY IS ?" for c in identity], "AND")
            + " LIMIT 2 OFFSET 0",
            [decode(v) for v in values],
        )
        row = cursor.fetchone()
        if not row:
            raise ValueError("Row disappeared; refresh")
        if cursor.fetchone():
            raise ValueError("Row identity is ambiguous")
        return projected_value(*row)
    raise ValueError("Unknown operation")


def filter_terms(filters, columns):
    if not isinstance(filters, list) or len(filters) > 16:
        raise ValueError("Use at most 16 field filters")
    terms, params = [], []
    for f in filters:
        if not isinstance(f, dict) or f.get("column") not in columns:
            raise ValueError("Filter column unavailable")
        field = quote(f["column"])
        op, kind, raw = f.get("op"), f.get("type"), f.get("input")
        if op in ("is null", "is not null"):
            terms.append(field + " " + op)
            continue
        if not isinstance(raw, str) or len(raw.encode("utf-8")) > 4096:
            raise ValueError("Filter value exceeds 4096 bytes or is invalid")
        if op == "contains" and kind == "text":
            terms.append("instr(lower(CAST(" + field + " AS TEXT)),lower(?)) > 0")
        elif op in ("=", "!=", "<", "<=", ">", ">="):
            terms.append(field + " " + op + " ?")
        else:
            raise ValueError("Invalid comparison for this operand type")
        if kind == "text":
            params.append(raw)
        elif kind == "integer":
            value = int(raw, 10)
            if not -(2**63) <= value < 2**63:
                raise ValueError("Integer outside signed 64-bit range")
            params.append(value)
        elif kind == "real":
            value = float(raw)
            if not math.isfinite(value):
                raise ValueError("Use a finite real number")
            params.append(value)
        else:
            raise ValueError("Unknown filter operand type")
    return terms, params


def validate_request(req):
    op = req.get("op")
    required = {"sources": {"table": str, "catalogId": str}, "verifyPage": {"catalogId": str, "revision": str}, "open": {"path": str}, "query": {"sql": str}, "page": {"table": str},
                "snapshot": {"context": dict}, "metadata": {}, "value": {
                    "table": str, "column": str, "identity": list, "values": list}}
    if not isinstance(op, str) or op not in required:
        raise ValueError("Unknown operation")
    for field, expected in required[op].items():
        if not isinstance(req.get(field), expected):
            raise ValueError(f"Invalid {op} request field {field}")
    if op in {"snapshot", "page"}:
        context = req["context"] if op == "snapshot" else req
        if not isinstance(context.get("table"), str):
            raise ValueError("Invalid table name")
        for key, kind in (("search", str), ("sort", str), ("desc", bool), ("offset", int),
                          ("columnOffset", int), ("relation", dict)):
            if key in context and type(context[key]) is not kind:
                raise ValueError(f"Invalid navigation field {key}")


reader = getattr(sys.stdin, "buffer", sys.stdin)
while True:
    line = reader.readline(FRAME_BYTES + 1)
    if not line:
        break
    if len(line) > FRAME_BYTES:
        break
    req = {}
    try:
        candidate = json.loads(line)
        if not isinstance(candidate,dict):
            raise ValueError("Expected a request object")
        req = candidate
        if not isinstance(req.get("id"),int) or not isinstance(req.get("generation"),int):
            raise ValueError("Invalid request identity")
        validate_request(req)
        transactional = DB is not None and req["op"] != "open"
        if transactional:
            INTERNAL = True
            DB.execute("BEGIN")
            INTERNAL = False
        try:
            if transactional:
                READ_STATE = read_state()
                for field in ("catalogId","revision"):
                    if req.get(field) is not None and req[field] != READ_STATE[field]:
                        raise ValueError("Database changed; refresh and select the record again")
            if req["op"] in {"page", "value", "query", "snapshot"}:
                DB.text_factory = data_text
            result = handle(req)
            if file_id(FILE_PATH) != FILE_ID:
                raise ValueError("Database file replaced; refresh")

        finally:
            if DB is not None:
                DB.text_factory = str
            if DB is not None and DB.in_transaction:
                INTERNAL = True
                DB.rollback()
                INTERNAL = False
        response = {"id": req["id"], "generation": req["generation"], "result": result}
    except Exception as error:
        response = {
            "id": req.get("id", 0),
            "generation": req.get("generation", 0),
            "error": str(error),
        }
    wire = packed(response)
    limit = PAGE_BYTES if req.get("op") == "page" else FRAME_BYTES
    if len(wire) + 1 > limit:
        wire = packed({"id":req.get("id"), "generation":req.get("generation"), "error":"Serialized response exceeds byte limit"})
    print(wire, flush=True)
if DB:
    DB.close()
