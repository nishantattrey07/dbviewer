export type Value =
  | { kind: "null" }
  | { kind: "integer"; value: string }
  | { kind: "real"; value: number | string }
  | {
      kind: "text" | "blob";
      value: string;
      bytes: number;
      truncated: boolean;
      encoding?: string;
      invalidEncoding?: true;
    };
export interface Column {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  default: string | null;
  pk: number;
  hidden: number;
}
export interface ForeignKey {
  id: number;
  child: string;
  parent: string;
  declaredParent?: string;
  declaredTo?: string[];
  implicitParentKey?: boolean;
  keyCollations?: string[];
  from: string[];
  to: string[];
  resolved: boolean;
  reason?: string;
  onUpdate: string;
  onDelete: string;
  match: string;
}
export interface SourceRead { name: string; schema: "main" | null }
export interface DBObject {
  strict?: boolean;
  diagnostic?: string;
  name: string;
  kind: string;
  sql: string;
  columns: Column[];
  indexes: {
    name: string;
    sql: string | null;
    unique: boolean;
    origin: string;
    partial: boolean;
    columns: unknown[][];
  }[];
  triggers?: { name: string; sql: string }[];
  foreignKeys: ForeignKey[];
  rowid: string | null;
  withoutRowid: boolean;
}
export interface Result {
  columns: string[];
  rows: Value[][];
  truncated: boolean;
}
export interface Page extends Result {
  revision?: string;
  catalogId?: string;
  diagnostic?: string;
  identities: Value[][];
  identityColumns: string[];
  offset: number;
  hasMore: boolean;
  columnOffset?: number;
  totalColumns?: number;
  stable: boolean;
}
export interface OpenResult {
  trustedSchema?: false;
  fileId?: string;
  catalogId?: string;
  internalObjects?: DBObject[];
  path: string;
  sqlite: string;
  objects: DBObject[];
}
export type Request = { op: string; [key: string]: unknown };
export function terminalText(text: string, multiline = false): string {
  return text.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, (c) =>
    multiline && c === "\n"
      ? c
      : "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}
export function display(value: Value): string {
  if (value.kind === "null") return "NULL";
  if (value.kind === "text" && value.invalidEncoding) return `Invalid ${value.encoding} text · ${value.bytes} B`;
  // Reserve bare NULL for SQLite NULL. Escape quote-prefixed text as well
  // so a literal pair of quotes cannot masquerade as the empty string.
  if (value.kind === "text" && !value.truncated &&
      (!value.value || value.value === "NULL" || value.value.startsWith('"')))
    return terminalText(JSON.stringify(value.value));
  if (value.kind === "blob")
    return `BLOB ${value.bytes} B${value.truncated ? " …" : ""}`;
  return (
    terminalText(String(value.value)) +
    ("truncated" in value && value.truncated ? " …" : "")
  );
}
