import { describe, expect, it } from "vitest";
import { serverSchema } from "@/env";
import { smtpSettings } from "./mailer";

const base = {
  DATABASE_URL: "postgresql://u:p@localhost:5432/hr_web",
  BETTER_AUTH_SECRET: "x".repeat(32),
  BETTER_AUTH_URL: "https://hr.example.com",
};

const parse = (extra: Record<string, string | undefined>) =>
  serverSchema.safeParse({ ...base, ...extra });

const issues = (extra: Record<string, string>) => {
  const r = parse(extra);
  return r.success ? [] : r.error.issues.map((i) => i.path.join("."));
};

describe("SMTP env validation", () => {
  it("SMTP unset (or empty, as compose passes it) is valid and means off", () => {
    for (const extra of [
      {},
      {
        SMTP_HOST: "",
        SMTP_PORT: "",
        SMTP_FROM: "",
        SMTP_USER: "",
        SMTP_PASS: "",
        SMTP_SECURE: "",
      },
    ]) {
      const r = parse(extra);
      expect(r.success).toBe(true);
      expect(smtpSettings(r.data)).toBeNull();
    }
  });

  it("a full config parses; port 465 defaults to implicit TLS", () => {
    const r = parse({
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "465",
      SMTP_USER: "mailer",
      SMTP_PASS: "s3cret",
      SMTP_FROM: "HR <hr@example.com>",
    });
    expect(r.success).toBe(true);
    expect(smtpSettings(r.data)).toEqual({
      host: "smtp.example.com",
      port: 465,
      secure: true,
      user: "mailer",
      pass: "s3cret",
      from: "HR <hr@example.com>",
    });
  });

  it("defaults to port 587 with STARTTLS and no auth", () => {
    const r = parse({ SMTP_HOST: "mail", SMTP_FROM: "hr@example.com" });
    expect(smtpSettings(r.data)).toMatchObject({
      port: 587,
      secure: false,
      user: undefined,
    });
    const s = parse({
      SMTP_HOST: "mail",
      SMTP_FROM: "hr@example.com",
      SMTP_PORT: "2525",
      SMTP_SECURE: "true",
    });
    expect(smtpSettings(s.data)).toMatchObject({ port: 2525, secure: true });
  });

  it("rejects incomplete or malformed settings", () => {
    expect(issues({ SMTP_HOST: "mail" })).toEqual(["SMTP_FROM"]);
    expect(
      issues({
        SMTP_HOST: "mail",
        SMTP_FROM: "hr@example.com",
        SMTP_USER: "u",
      }),
    ).toEqual(["SMTP_PASS"]);
    expect(issues({ SMTP_PORT: "70000" })).toEqual(["SMTP_PORT"]);
    expect(issues({ SMTP_HOST: "smtp://mail" })).toContain("SMTP_HOST");
    expect(issues({ SMTP_FROM: "not an address" })).toEqual(["SMTP_FROM"]);
    expect(issues({ SMTP_FROM: "HR <hr@example.com>\nBcc: x@y.z" })).toEqual([
      "SMTP_FROM",
    ]);
    expect(issues({ SMTP_SECURE: "maybe" })).toEqual(["SMTP_SECURE"]);
  });

  it("unvalidated raw env fails closed", () => {
    expect(
      smtpSettings({
        SMTP_HOST: "mail",
        SMTP_FROM: "hr@example.com",
        SMTP_PORT: "587",
      } as never),
    ).toBeNull();
  });
});
