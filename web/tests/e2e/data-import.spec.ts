import { readFile } from "node:fs/promises";

import { BACKEND_TAG } from "../support/env";
import { expect, test } from "../support/fixtures";
import { expectHeading } from "../support/pages/common";

// Issue #32 frontend: the /employees/import wizard and the /data export card
// (spec docs/design/csv-import.md).

const run = () =>
  `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();

test.describe("CSV import wizard", { tag: BACKEND_TAG }, () => {
  test("HR uploads, maps, sees an error row in the dry run, skips it and imports", async ({
    hr,
  }) => {
    const id = run();
    const last = `Imported${id}`;
    const dept = `Logistics ${id}`;
    // "Joined on" isn't a known alias, so it needs a manual mapping.
    const csv = [
      "Employee number,Given name,Surname,Dept,Position,Joined on,Email",
      `IMP-${id}-1,Ivy,${last},Finance,Accountant,2026-01-05,`,
      `IMP-${id}-2,Oscar,${last},${dept},Accountant,2026-02-01,oscar.${id.toLowerCase()}@example.com`,
      `IMP-${id}-3,Bad,${last},Finance,Accountant,2026-01-05,not-an-email`,
    ].join("\r\n");
    const page = hr.page;

    await page.goto("/dashboard");
    await hr.shell.go("Import and export");
    await expectHeading(page, "Import and export");
    await page.getByRole("link", { name: "Start import" }).click();
    await expectHeading(page, "Import data");
    await expect(page.locator('[aria-current="step"]')).toContainText("Upload");

    // Step 1: upload.
    await page.getByLabel("CSV file").setInputFiles({
      name: "staff.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv, "utf8"),
    });
    await expect(page.getByTestId("chosen-file")).toContainText("3 rows");
    await page.getByRole("button", { name: "Next: map columns" }).click();

    // Step 2: map columns.
    await expect(
      page.getByRole("heading", { level: 2, name: "Map columns" }),
    ).toBeFocused();
    await expect(page).toHaveTitle(/Step 2 of 5/);
    await expect(page.getByText("We matched 6 of 7 columns.")).toBeVisible();
    await expect(page.getByLabel("Import 'Surname' as")).toHaveValue(
      "lastName",
    );
    await expect(
      page.getByText("Required field not mapped: Hire date"),
    ).toBeVisible();
    const next = page.getByRole("button", { name: "Next: check data" });
    await expect(next).toBeDisabled();
    await page.getByLabel("Import 'Joined on' as").selectOption("hireDate");
    await expect(page.getByText(/Required field not mapped/)).toHaveCount(0);
    await next.click();

    // Step 3: dry run.
    await expect(
      page.getByRole("heading", { level: 2, name: "Check your data" }),
    ).toBeFocused();
    const tiles = page.getByTestId("count-tiles");
    await expect(tiles).toContainText("2new");
    await expect(tiles).toContainText("1error");
    await expect(page.getByText(dept, { exact: true })).toBeVisible();
    const table = page.getByTestId("review-table");
    await expect(table.getByRole("row")).toHaveCount(2);
    await expect(table).toContainText("Enter a valid email address");
    await expect(
      table.getByRole("cell", { name: "4", exact: true }),
    ).toBeVisible();

    await page.getByLabel("Show").selectOption("new");
    await expect(table.getByRole("row")).toHaveCount(3);
    await expect(table).toContainText("Will be added");

    const confirm = page.getByRole("button", { name: "Next: confirm" });
    await expect(confirm).toBeDisabled();
    await expect(confirm).toHaveAccessibleDescription(/skip the rest/);
    // Disabled but focusable: a click must not open the dialog.
    await confirm.click({ force: true });
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await page
      .getByLabel("Import the valid rows and skip rows with errors")
      .check();
    await expect(confirm).toBeEnabled();

    // Step 4: confirm.
    await confirm.click();
    const dialog = page.getByRole("alertdialog");
    await expect(
      dialog.getByRole("heading", { name: "Import 2 employees?" }),
    ).toBeVisible();
    await expect(dialog).toContainText("skip 1 row with errors");
    await expect(page.getByTestId("step-text")).toHaveText(
      "Step 4 of 5: Confirm",
    );
    await dialog.getByRole("button", { name: "Import 2 employees" }).click();

    // Step 5: result.
    await expect(
      page.getByRole("heading", { level: 2, name: "Import complete" }),
    ).toBeFocused();
    await expect(page.getByTestId("import-result")).toHaveText(
      "2 added · 0 updated · 1 skipped",
    );
    await expect(page.getByText(`departments ${dept}`)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Download skipped rows (CSV)" }),
    ).toBeVisible();

    await page.getByRole("link", { name: "View employees" }).click();
    await expectHeading(page, "Employees");
    await expect(
      page.getByRole("link", { name: `Ivy ${last}`, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: `Oscar ${last}`, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: `Bad ${last}`, exact: true }),
    ).toHaveCount(0);
  });

  test("a file that isn't a CSV is refused on step 1", async ({ hr }) => {
    await hr.page.goto("/employees/import");
    const input = hr.page.getByLabel("CSV file");
    await input.setInputFiles({
      name: "staff.xlsx",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("PK"),
    });
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(input).toHaveAccessibleDescription(/isn't a CSV/);
    await expect(
      hr.page.getByRole("button", { name: "Next: map columns" }),
    ).toBeDisabled();
  });

  test("the employee list offers Import", async ({ hr }) => {
    await hr.page.goto("/employees");
    await hr.page.getByRole("link", { name: "Import", exact: true }).click();
    await expect(hr.page).toHaveURL("/employees/import");
  });
});

test.describe("Data export", { tag: BACKEND_TAG }, () => {
  test("HR downloads the employee CSV and a full JSON export", async ({
    hr,
  }) => {
    const page = hr.page;
    await page.goto("/data");

    await page.getByLabel("What to export").selectOption("employees");
    await page.getByLabel("CSV", { exact: true }).check();
    let pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download export (CSV)" }).click();
    const csv = await pending;
    expect(csv.suggestedFilename()).toMatch(/^hr-employees-.*\.csv$/);
    const csvText = await readFile((await csv.path())!, "utf8");
    expect(csvText.replace(/^﻿/, "")).toMatch(
      /^Employee number,First name,Middle name,Last name,Email/,
    );
    expect(csvText).toContain("John");

    await page.getByLabel("What to export").selectOption("all");
    await page.getByLabel("JSON", { exact: true }).check();
    await page.getByLabel("Include terminated employees").check();
    pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download export (JSON)" }).click();
    const json = await pending;
    expect(json.suggestedFilename()).toMatch(/^hr-export-.*\.json$/);
    const data = JSON.parse(await readFile((await json.path())!, "utf8"));
    expect(data.formatVersion).toBe(1);
    expect(Array.isArray(data.employees)).toBe(true);
    expect(Array.isArray(data.departments)).toBe(true);
    expect(Array.isArray(data.leaveRequests)).toBe(true);
    expect(JSON.stringify(data)).not.toContain("passwordHash");
  });
});
