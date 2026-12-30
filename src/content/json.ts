/** Format tokens without parsing numbers into floating-point values. */
export function formatJson(source: string): string {
  try {
    JSON.parse(source);
  } catch {
    return source;
  } // validation only; original numeric tokens are retained
  let out = "",
    level = 0,
    quoted = false,
    escape = false;
  for (const char of source) {
    if (out.length > 2 * 1024 * 1024 || level > 80) return source;
    if (quoted) {
      out += char;
      if (escape) escape = false;
      else if (char === "\\") escape = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') {
      quoted = true;
      out += char;
    } else if (char === "{" || char === "[") {
      level++;
      out += char + "\n" + "  ".repeat(level);
    } else if (char === "}" || char === "]") {
      level = Math.max(0, level - 1);
      out += "\n" + "  ".repeat(level) + char;
    } else if (char === ",") {
      out += ",\n" + "  ".repeat(level);
    } else if (char === ":") out += ": ";
    else if (!/\s/.test(char)) out += char;
  }
  return out;
}
