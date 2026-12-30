import { operators } from "./filters";
// The worker writes ASCII JSON. Validate each operation before exposing its result to the UI.
type Dict = Record<string, unknown>;
const object = (v: unknown): v is Dict =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");
const uint = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
function value(v: unknown): boolean {
  if (!object(v)) return false;
  switch (v.kind) {
    case "null":
      return true;
    case "integer":
      return typeof v.value === "string" && /^-?\d+$/.test(v.value);
    case "real":
      return (
        typeof v.value === "number" ||
        ["inf", "-inf", "nan"].includes(String(v.value))
      );
    case "text":
    case "blob":
      return (
        typeof v.value === "string" &&
        uint(v.bytes) &&
        (v.encoding === undefined || (typeof v.encoding === "string" && ["UTF-8", "UTF-16le", "UTF-16be"].includes(v.encoding))) &&
        (v.invalidEncoding === undefined || (v.kind === "text" && v.invalidEncoding === true && v.truncated === true && typeof v.encoding === "string")) &&
        typeof v.truncated === "boolean"
      );
    default:
      return false;
  }
}
function result(v: unknown): v is Dict {
  if (
    !object(v) ||
    !strings(v.columns) ||
    !Array.isArray(v.rows) ||
    typeof v.truncated !== "boolean"
  )
    return false;
  const n = v.columns.length;
  return v.rows.every(
    (r) => Array.isArray(r) && r.length === n && r.every(value),
  );
}
function page(v: unknown): boolean {
  if (
    !result(v) ||
    !Array.isArray(v.rows) ||
    !Array.isArray(v.identities) ||
    !strings(v.identityColumns)
  )
    return false;
  const width = v.identityColumns.length;
  return (
    uint(v.offset) &&
    typeof v.catalogId === "string" && !!v.catalogId &&
    typeof v.revision === "string" && !!v.revision &&
    (v.diagnostic === undefined || typeof v.diagnostic === "string") &&
    (v.columnOffset === undefined || uint(v.columnOffset)) &&
    (v.totalColumns === undefined || (uint(v.totalColumns) && Array.isArray(v.columns) &&
      Number(v.columnOffset ?? 0) + v.columns.length <= Number(v.totalColumns))) &&
    typeof v.hasMore === "boolean" &&
    typeof v.stable === "boolean" &&
    v.rows.length <= 100 &&
    (!v.hasMore || v.rows.length > 0) &&
    v.identities.length === v.rows.length &&
    v.identities.every(
      (k) =>
        Array.isArray(k) &&
        (k.length === 0 || k.length === width) &&
        k.every(value),
    )
  );
}
function catalog(v: unknown): v is Dict {
  if (!object(v)) return false;
  const optionalText = (s: unknown) => s == null || typeof s === "string";
  return [v.objects, v.internalObjects].every(
    (list) =>
      Array.isArray(list) &&
      list.every(
        (o) =>
          object(o) &&
          typeof o.name === "string" &&
          typeof o.kind === "string" &&
          optionalText(o.sql) &&
          optionalText(o.diagnostic) &&
          optionalText(o.rowid) &&
          typeof o.strict === "boolean" &&
          typeof o.withoutRowid === "boolean" &&
          Array.isArray(o.columns) &&
          o.columns.every(
            (c) =>
              object(c) &&
              typeof c.name === "string" &&
              typeof c.type === "string" &&
              uint(c.cid) &&
              uint(c.pk) &&
              (c.notnull === 0 || c.notnull === 1) &&
              uint(c.hidden) && Number(c.hidden) <= 3 &&
              optionalText(c.default),
          ) &&
          (o.triggers === undefined ||
            (Array.isArray(o.triggers) &&
              o.triggers.every(
                (t) =>
                  object(t) &&
                  typeof t.name === "string" &&
                  typeof t.sql === "string",
              ))) &&
          Array.isArray(o.indexes) &&
          o.indexes.every(
            (i) =>
              object(i) &&
              typeof i.name === "string" &&
              typeof i.unique === "boolean" &&
              typeof i.partial === "boolean" &&
              optionalText(i.sql) &&
              typeof i.origin === "string" &&
              Array.isArray(i.columns) &&
              i.columns.every((r, n) => Array.isArray(r) && r.length === 6 &&
                r[0] === n && Number.isSafeInteger(r[1]) && r[1] >= -2 &&
                (r[2] === null || typeof r[2] === "string") &&
                (r[3] === 0 || r[3] === 1) && (r[4] === null || typeof r[4] === "string") &&
                (r[5] === 0 || r[5] === 1)),
          ) &&
          Array.isArray(o.foreignKeys) &&
          o.foreignKeys.every(
            (f) =>
              object(f) &&
              uint(f.id) &&
              typeof f.child === "string" &&
              typeof f.parent === "string" &&
              optionalText(f.declaredParent) &&
              (f.implicitParentKey === undefined || typeof f.implicitParentKey === "boolean") &&
              typeof f.resolved === "boolean" &&
              typeof f.onUpdate === "string" &&
              typeof f.onDelete === "string" &&
              typeof f.match === "string" &&
              optionalText(f.reason) &&
              strings(f.from) &&
              Array.isArray(f.to) &&
              f.child === o.name && f.from.length > 0 && f.from.length === f.to.length &&
              (f.keyCollations === undefined || (strings(f.keyCollations) && f.keyCollations.length === f.from.length)) &&
              (f.declaredTo === undefined || (strings(f.declaredTo) && f.declaredTo.length === f.from.length)) &&
              f.to.every(t => typeof t === "string" || (!f.resolved && t === null)),
          ),
      ),
  );
}
export function validResponse(op: string, v: unknown): boolean {
  switch (op) {
    case "open":
      return (
        catalog(v) &&
        v.trustedSchema === false &&
        typeof v.revision === "string" && !!v.revision &&
        typeof v.path === "string" &&
        typeof v.sqlite === "string" &&
        typeof v.fileId === "string" &&
        typeof v.catalogId === "string" && v.catalogId.startsWith(v.fileId + ":")
      );
    case "snapshot":
      return (
        catalog(v) &&
        typeof v.catalogId === "string" &&
        object(v.context) &&
        uint(v.context.offset) &&
        typeof v.context.search === "string" &&
        (v.context.filters === undefined ||
          (Array.isArray(v.context.filters) &&
            v.context.filters.length <= 16 &&
            v.context.filters.every(
              (f) =>
                object(f) &&
                typeof f.column === "string" &&
                operators.some((op) => op === f.op) &&
                ["integer", "text", "real"].some((type) => type === f.type) &&
                typeof f.input === "string",
            ))) &&
        typeof v.context.table === "string" &&
        typeof v.exists === "boolean" &&
        typeof v.revision === "string" && !!v.revision &&
        (v.page === null || (object(v.page) && page(v.page) &&
          v.page.revision === v.revision && v.page.catalogId === v.catalogId &&
          v.page.offset === v.context.offset))
      );
    case "verifyPage":
      return typeof v === "string" && v.length > 0;
    case "sources":
      return Array.isArray(v) && v.every(r => object(r) &&
        typeof r.name === "string" && (r.schema === "main" || r.schema === null));
    case "metadata":
      return catalog(v);
    case "page":
      return page(v);
    case "query":
      return result(v) && typeof v.catalogId === "string" && v.catalogId.length > 0 &&
        typeof v.revision === "string" && v.revision.length > 0;
    case "value":
      return value(v);
    default:
      return false;
  }
}
