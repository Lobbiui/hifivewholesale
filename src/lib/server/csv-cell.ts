export function csvCell(value: unknown) {
  const text = String(value ?? "");
  const formula = typeof value === "string" &&
    /^[\s\uFEFF]*[=+@-]/u.test(text) && !/^-?\d+(?:\.\d+)?$/u.test(text);
  return `"${(formula ? `'${text}` : text).replaceAll('"', '""')}"`;
}
