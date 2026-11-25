import { describe, expect, it } from "vitest";
import { BOM, encodeCell, encodeCsv, parseCsv } from "./csv";

describe("encodeCell", () => {
  it("quotes every cell and doubles inner quotes", () => {
    expect(encodeCell("plain")).toBe('"plain"');
    expect(encodeCell('say "hi"')).toBe('"say ""hi"""');
    expect(encodeCell("")).toBe('""');
  });
});

describe("encodeCsv", () => {
  it("starts with a BOM, separates rows with CRLF and ends with CRLF", () => {
    expect(encodeCsv(["a", "b"], [["1", "2"]])).toBe(`${BOM}"a","b"\r\n"1","2"\r\n`);
  });

  it("refuses a row whose width differs from the header", () => {
    expect(() => encodeCsv(["a", "b"], [["1"]])).toThrow("row 1 has 1 cells, header has 2");
  });

  it("round-trips commas, quotes, CRLF and LF inside cells, unicode and empty cells", () => {
    const header = ["id", "reply", "note"];
    const rows = [
      ["x-1", 'Hi, "Sam" —\nyour refund of $12.50, ok?\r\nThanks', ""],
      ["x-2", "", "a,b"],
      ["x-3", '"', "  leading and trailing spaces  "],
    ];
    expect(parseCsv(encodeCsv(header, rows))).toEqual([header, ...rows]);
  });
});

describe("parseCsv", () => {
  it("accepts bare cells, LF line ends, no BOM and no trailing newline", () => {
    expect(parseCsv('a,b\n1,"x,y"')).toEqual([
      ["a", "b"],
      ["1", "x,y"],
    ]);
  });

  it("keeps a trailing empty cell", () => {
    expect(parseCsv('"a",""\r\n')).toEqual([["a", ""]]);
  });

  it("rejects an unclosed quote", () => {
    expect(() => parseCsv('"a,b\n')).toThrow("unclosed quote");
  });

  it("rejects a quote inside a bare cell and text after a closing quote", () => {
    expect(() => parseCsv('ab"c\n')).toThrow("stray quote in row 1");
    expect(() => parseCsv('"ab"c\n')).toThrow("text after a closing quote in row 1");
  });
});
