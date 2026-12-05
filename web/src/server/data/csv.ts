import "server-only";

import type { ImportDelimiter } from "@/contracts/data";

// Hand-written RFC 4180 reader and writer (ADR-0012 §6): no CSV dependency.

export const UTF8_BOM = "﻿";

export class CsvFormatError extends Error {
  override readonly name = "CsvFormatError";
  constructor(
    readonly kind: "not-csv" | "encoding" | "unterminated-quote",
    message: string,
  ) {
    super(message);
  }
}

/**
 * Bytes to text: UTF-8 only (a leading BOM is dropped). Binary files (a ZIP,
 * so also .xlsx, or anything with NUL bytes) are "not-csv"; invalid UTF-8 is
 * "encoding".
 */
export function decodeCsvBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    throw new CsvFormatError("not-csv", "ZIP or XLSX file");
  }
  if (bytes.includes(0)) {
    throw new CsvFormatError("not-csv", "Binary file");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      bytes,
    );
  } catch {
    throw new CsvFormatError("encoding", "Not valid UTF-8");
  }
  return text.startsWith(UTF8_BOM) ? text.slice(1) : text;
}

/**
 * "," or ";" (Excel in many European locales): whichever appears more often
 * outside quotes in the first record. Ties go to ",".
 */
export function detectDelimiter(text: string): ImportDelimiter {
  let commas = 0;
  let semicolons = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted) {
      if (ch === "\n" || ch === "\r") break;
      if (ch === ",") commas++;
      else if (ch === ";") semicolons++;
    }
  }
  return semicolons > commas ? ";" : ",";
}

/**
 * Parses CSV text into records. Quoted fields may hold the delimiter, `""`
 * and line breaks; records end at CRLF, LF or CR. A trailing line break adds
 * no record. Lenient where RFC 4180 is silent: a quote inside an unquoted
 * field, or text after a closing quote, is kept as written. An unclosed
 * quote throws.
 */
export function parseCsv(text: string, delimiter: ImportDelimiter): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const n = text.length;
  let atFieldStart = true;

  const endField = () => {
    record.push(field);
    field = "";
    atFieldStart = true;
  };
  const endRecord = () => {
    endField();
    records.push(record);
    record = [];
  };

  while (i < n) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && atFieldStart) {
      quoted = true;
      atFieldStart = false;
      i++;
      continue;
    }
    if (ch === delimiter) {
      endField();
      i++;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      endRecord();
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += ch;
    atFieldStart = false;
    i++;
  }
  if (quoted) {
    throw new CsvFormatError("unterminated-quote", "Unclosed quoted field");
  }
  // Last record without a trailing line break.
  if (field !== "" || record.length > 0 || !atFieldStart) endRecord();
  return records;
}

const FORMULA_START = /^[=+\-@\t\r]/;
const GUARDED_FORMULA = /^'[=+\-@\t\r]/;

/**
 * Spreadsheet formula injection guard (OWASP): a cell starting with
 * = + - @ tab or CR gets a leading apostrophe, so Excel and Sheets show it as
 * text instead of running it.
 */
export function neutraliseFormula(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}

/**
 * The importer's inverse of neutraliseFormula: drops the apostrophe only
 * where the exporter would have added one, so export -> import round-trips.
 */
export function restoreFormula(value: string): string {
  return GUARDED_FORMULA.test(value) ? value.slice(1) : value;
}

function csvCell(value: string | null | undefined): string {
  const v = neutraliseFormula(value ?? "");
  return /[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
}

/**
 * RFC 4180 text: comma-separated, CRLF line ends, fields quoted when needed,
 * every cell formula-guarded, with a UTF-8 BOM so Excel reads it as UTF-8.
 */
export function toCsv(rows: readonly (readonly (string | null)[])[]): string {
  return UTF8_BOM + rows.map((r) => r.map(csvCell).join(",") + "\r\n").join("");
}
