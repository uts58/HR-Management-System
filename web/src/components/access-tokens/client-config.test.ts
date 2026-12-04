import { describe, expect, it } from "vitest";

import { claudeCodeCommand, shellQuote } from "./client-config";

const SECRET = "hrm_pat_k3x9q2mf_Qv3-AbC_dEf0123456789abcdefghijklmnopqrstu";

describe("shellQuote", () => {
  it("double-quotes plain values", () => {
    expect(shellQuote("Authorization: Bearer abc_-1")).toBe(
      '"Authorization: Bearer abc_-1"',
    );
  });

  it("single-quotes values with shell metacharacters", () => {
    expect(shellQuote("a$b")).toBe("'a$b'");
    expect(shellQuote('a"b')).toBe(`'a"b'`);
    expect(shellQuote("a`b!")).toBe("'a`b!'");
  });

  it("escapes single quotes", () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
  });
});

describe("claudeCodeCommand", () => {
  it("builds the documented one-line command", () => {
    expect(claudeCodeCommand("https://hr.example.com/api/mcp", SECRET)).toBe(
      `claude mcp add --transport http hr-system https://hr.example.com/api/mcp --header "Authorization: Bearer ${SECRET}"`,
    );
  });

  it("quotes an endpoint with shell metacharacters", () => {
    expect(claudeCodeCommand("https://hr.example.com/a b", SECRET)).toContain(
      ` hr-system "https://hr.example.com/a b" --header `,
    );
  });
});
