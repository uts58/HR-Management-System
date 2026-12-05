import { crc32, inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { zip } from "./zip";

/** Reads a ZIP through its central directory, checking every CRC. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const buf = Buffer.from(bytes);
  const eocd = buf.length - 22;
  expect(buf.readUInt32LE(eocd)).toBe(0x06054b50);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    expect(buf.readUInt16LE(p + 8) & 0x0800).toBe(0x0800);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    expect(buf.readUInt32LE(local)).toBe(0x04034b50);
    const localNameLen = buf.readUInt16LE(local + 26);
    const start = local + 30 + localNameLen;
    const data = inflateRawSync(buf.subarray(start, start + csize));
    expect(data.length).toBe(usize);
    expect(crc32(data)).toBe(crc);
    out.set(name, data.toString("utf8"));
    p += 46 + nameLen;
  }
  return out;
}

describe("zip", () => {
  it("writes entries any reader can list, inflate and CRC-check", () => {
    const enc = new TextEncoder();
    const files = {
      "employees.csv": "Employee number,First name\r\nE1,Zoë\r\n",
      "leave.csv": "x".repeat(10_000),
      "empty.csv": "",
    };
    const bytes = zip(
      Object.entries(files).map(([name, text]) => ({
        name,
        data: enc.encode(text),
      })),
      new Date("2026-12-04T10:20:30Z"),
    );
    expect(Object.fromEntries(unzip(bytes))).toEqual(files);
  });

  it("stores the timestamp as a DOS date and time", () => {
    const bytes = Buffer.from(
      zip(
        [{ name: "a", data: new Uint8Array([1]) }],
        new Date("2026-12-04T10:20:30Z"),
      ),
    );
    const time = bytes.readUInt16LE(10);
    const date = bytes.readUInt16LE(12);
    expect([time >> 11, (time >> 5) & 63, (time & 31) * 2]).toEqual([
      10, 20, 30,
    ]);
    expect([(date >> 9) + 1980, (date >> 5) & 15, date & 31]).toEqual([
      2026, 12, 4,
    ]);
  });
});
