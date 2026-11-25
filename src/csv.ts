// Minimal RFC 4180 CSV: every cell quoted, quotes doubled, CRLF between rows, newlines allowed
// inside cells. Used by export-labels (encode) and, next, import-labels (parse).

/** Byte-order mark so spreadsheet apps (Excel in particular) read the file as UTF-8. */
export const BOM = "﻿";

export function encodeCell(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

/** Rows to CSV text, with a BOM and a trailing CRLF. Every row must have the header's width. */
export function encodeCsv(header: readonly string[], rows: readonly (readonly string[])[]): string {
  for (const [i, row] of rows.entries()) {
    if (row.length !== header.length) throw new Error(`row ${i + 1} has ${row.length} cells, header has ${header.length}`);
  }
  const line = (cells: readonly string[]) => cells.map(encodeCell).join(",");
  return BOM + [header, ...rows].map(line).join("\r\n") + "\r\n";
}

/**
 * CSV text to rows (header included). Accepts quoted or bare cells, CRLF or LF, an optional BOM
 * and an optional trailing newline. Throws on a stray quote inside a bare cell or an unclosed quote.
 */
export function parseCsv(text: string): string[][] {
  const s = text.startsWith(BOM) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let i = 0;
  let quoted = false; // inside a quoted cell
  let wasQuoted = false; // the current cell started with a quote and has closed
  const endCell = () => {
    row.push(cell);
    cell = "";
    wasQuoted = false;
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };
  while (i < s.length) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        wasQuoted = true;
        i++;
        continue;
      }
      cell += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      if (cell !== "" || wasQuoted) throw new Error(`stray quote in row ${rows.length + 1}`);
      quoted = true;
      i++;
    } else if (ch === ",") {
      endCell();
      i++;
    } else if (ch === "\r" && s[i + 1] === "\n") {
      endRow();
      i += 2;
    } else if (ch === "\n") {
      endRow();
      i++;
    } else {
      if (wasQuoted) throw new Error(`text after a closing quote in row ${rows.length + 1}`);
      cell += ch;
      i++;
    }
  }
  if (quoted) throw new Error("unclosed quote at end of file");
  if (cell !== "" || wasQuoted || row.length > 0) endRow();
  return rows;
}
