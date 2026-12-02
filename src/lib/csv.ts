const BOM = "\uFEFF";
const DELIMITER = ";";

function escapeCell(value: string | number): string {
  let text = String(value);
  // Cegah formula injection termasuk awalan tab/CR atau spasi sebelum =, +, -, @.
  if (typeof value === "string" && /^(?:[\t\r]|[\s]*[=+\-@])/.test(text)) {
    text = `'${text}`;
  }
  if (/[",;\r\n]/.test(text)) {
    text = `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildCsv(headers: string[], rows: Array<Array<string | number>>): string {
  const lines = [headers, ...rows].map((row) =>
    row.map(escapeCell).join(DELIMITER)
  );
  return BOM + lines.join("\r\n") + "\r\n";
}

export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "ujian"
  );
}
