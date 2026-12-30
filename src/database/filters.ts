export const operators = [
  "=",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "contains",
  "is null",
  "is not null",
] as const;
export type OperandType = "text" | "integer" | "real";
export type ColumnFilter = {
  column: string;
  op: (typeof operators)[number];
  type: OperandType;
  input: string;
};
export function describeFilter(f: ColumnFilter) {
  if (f.op === "is null" || f.op === "is not null")
    return f.column + " " + f.op;
  return (
    f.column +
    " " +
    f.op +
    " " +
    (f.type === "text" ? JSON.stringify(f.input) : f.input)
  );
}
