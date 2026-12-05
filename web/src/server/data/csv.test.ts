import { describe, expect, it } from "vitest";
import {
  CsvFormatError,
  decodeCsvBytes,
  detectDelimiter,
  neutraliseFormula,
  parseCsv,
  restoreFormula,
  toCsv,
  UTF8_BOM,
} from "./csv";

const enc = (s: string) => new TextEncoder().encode(s);

describe("parseCsv", () => {
  it("splits simple records and fields", () => {
    expect(parseCsv("a,b,c\n1,2,3\n", ",")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("accepts CRLF, LF and lone CR line ends, with or without a final one", () => {
    expect(parseCsv("a,b\r\n1,2\r\n", ",")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(parseCsv("a,b\r1,2", ",")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(parseCsv("a,b\n1,2", ",")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("keeps commas, quotes and line breaks inside quoted fields", () => {
    const text = 'name,note\n"Rahman, Ayesha","She said ""hi""\nthen left"\r\n';
    expect(parseCsv(text, ",")).toEqual([
      ["name", "note"],
      ["Rahman, Ayesha", 'She said "hi"\nthen left'],
    ]);
  });

  it("keeps empty fields, including a trailing one", () => {
    expect(parseCsv("a,,c,\n", ",")).toEqual([["a", "", "c", ""]]);
    expect(parseCsv('""\n', ",")).toEqual([[""]]);
  });

  it("turns a blank line into a one-empty-cell record (callers skip it)", () => {
    expect(parseCsv("a\n\nb\n", ",")).toEqual([["a"], [""], ["b"]]);
  });

  it("returns no records for empty text", () => {
    expect(parseCsv("", ",")).toEqual([]);
  });

  it("uses the semicolon delimiter when asked", () => {
    expect(parseCsv('a;b\n"x;y";2\n', ";")).toEqual([
      ["a", "b"],
      ["x;y", "2"],
    ]);
  });

  it("is lenient with stray quotes in unquoted fields", () => {
    expect(parseCsv('5" screen,b\n', ",")).toEqual([['5" screen', "b"]]);
    expect(parseCsv('"a"b,c\n', ",")).toEqual([["ab", "c"]]);
  });

  it("throws on an unclosed quote", () => {
    expect(() => parseCsv('a,"b\n1,2', ",")).toThrow(CsvFormatError);
  });
});

describe("detectDelimiter", () => {
  it("picks the more common of , and ; in the header, outside quotes", () => {
    expect(detectDelimiter("a,b,c\n1;2;3;4;5")).toBe(",");
    expect(detectDelimiter("a;b;c\n1,2")).toBe(";");
    expect(detectDelimiter('"a,b,c";d;e\n')).toBe(";");
    expect(detectDelimiter("single\n")).toBe(",");
  });
});

describe("decodeCsvBytes", () => {
  it("drops a UTF-8 BOM and keeps non-ASCII text", () => {
    expect(decodeCsvBytes(enc(`${UTF8_BOM}name\nZoë`))).toBe("name\nZoë");
  });

  it("rejects invalid UTF-8 as an encoding problem", () => {
    const latin1 = new Uint8Array([
      0x6e, 0x61, 0x6d, 0x65, 0x0a, 0x5a, 0x6f, 0xeb,
    ]);
    expect(() => decodeCsvBytes(latin1)).toThrow(
      expect.objectContaining({ kind: "encoding" }),
    );
  });

  it("rejects ZIP/XLSX and other binary files as not CSV", () => {
    expect(() => decodeCsvBytes(new Uint8Array([0x50, 0x4b, 3, 4]))).toThrow(
      expect.objectContaining({ kind: "not-csv" }),
    );
    expect(() => decodeCsvBytes(new Uint8Array([0x61, 0, 0x62]))).toThrow(
      expect.objectContaining({ kind: "not-csv" }),
    );
  });
});

describe("formula injection guard", () => {
  it.each(["=SUM(A1)", "+44 20", "-5", "@cmd", "\tx", "\rx"])(
    "prefixes %j with an apostrophe and restores it",
    (v) => {
      expect(neutraliseFormula(v)).toBe(`'${v}`);
      expect(restoreFormula(neutraliseFormula(v))).toBe(v);
    },
  );

  it("leaves ordinary values alone in both directions", () => {
    for (const v of ["Ayesha", "2024-01-01", "'quoted", "", "a=b"]) {
      expect(neutraliseFormula(v)).toBe(v);
      expect(restoreFormula(v)).toBe(v);
    }
  });
});

describe("toCsv", () => {
  it("writes a BOM, CRLF line ends, quotes only where needed, and guards formulas", () => {
    const out = toCsv([
      ["a", "b"],
      ["x, y", 'say "hi"'],
      ["line\nbreak", null],
      ["=1+1", "+49 30 123"],
    ]);
    expect(out).toBe(
      `${UTF8_BOM}a,b\r\n"x, y","say ""hi"""\r\n"line\nbreak",\r\n'=1+1,'+49 30 123\r\n`,
    );
  });

  it("round-trips through parseCsv and restoreFormula", () => {
    const rows = [
      ["Name", "Note", "Phone"],
      ["Zoë, Jr.", 'a "quote"\r\nnext', "+880 1711"],
      ["", "-", "@x"],
    ];
    const text = toCsv(rows).slice(1);
    const back = parseCsv(text, ",").map((r) => r.map(restoreFormula));
    expect(back).toEqual(rows);
  });
});
