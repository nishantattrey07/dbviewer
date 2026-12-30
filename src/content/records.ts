import type { Page, Value } from "../database/protocol";
const LIMIT = 1024 * 1024;
function jsonCell(v: Value): string {
  if ("truncated" in v && v.truncated)
    throw Error("Incomplete value. Reduce the result or inspect the cell.");
  if (v.kind === "null") return "null";
  if (v.kind === "integer") return v.value;
  if (v.kind === "blob") return JSON.stringify({ base64: v.value });
  if (v.kind === "real" && typeof v.value === "string")
    return JSON.stringify({ real: v.value });
  return JSON.stringify(v.value);
}
// Use a visible, non-formula prefix rather than relying on CSV quotes or on an
// apostrophe that some importers strip. Normalization is for detection only.
const csvTextPrefix = "Text: ";
const csvControls = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
function spreadsheetText(text: string, ordinary: string): string {
  const start = text.normalize("NFKC");
  if (
    !csvControls.test(text) &&
    !/^(?:[=+@'"-]|\p{White_Space}|sep=)/iu.test(start) &&
    !text.startsWith(csvTextPrefix)
  )
    return ordinary;
  return csvTextPrefix + JSON.stringify(text).replace(
    /[\p{Cc}\p{Cf}\u2028\u2029]/gu,
    (c) => c.split("").map((unit) => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0")).join(""),
  );
}
function csvField(text: string) {
  return '"' + text.replaceAll('"', '""') + '"';
}
export function serializeRecords(
  page: Page,
  format: "json" | "csv",
  selected?: number,
) {
  if (page.diagnostic || !page.rows.length) throw Error("No records to export");
  if ((page.totalColumns ?? page.columns.length) !== page.columns.length)
    throw Error("Incomplete record. This table spans multiple column windows.");
  const rows = selected === undefined ? page.rows : [page.rows[selected]];
  if (!rows.length || rows.length > 100)
    throw Error("Export requires 1–100 records");
  let output =
    format === "json"
      ? '{"columns":' + JSON.stringify(page.columns) + ',"rows":['
      : page.columns.map((c) => csvField(spreadsheetText(c, c))).join(",") + "\r\n";
  let size = Buffer.byteLength(output);
  for (const [index, row] of rows.entries()) {
    if (!row || row.length !== page.columns.length)
      throw Error("Incomplete record");
    const cells = row.map(jsonCell);
    const line =
      format === "json"
        ? (index ? "," : "") + "[" + cells.join(",") + "]"
        : cells.map((cell, i) => {
            const value = row[i]!;
            return csvField(value.kind === "text" ? spreadsheetText(value.value, cell) : cell);
          }).join(",") + "\r\n";
    size += Buffer.byteLength(line);
    if (size + (format === "json" ? 2 : 0) > LIMIT)
      throw Error("Export exceeds 1 MiB");
    output += line;
  }
  return output + (format === "json" ? "]}" : "");
}
