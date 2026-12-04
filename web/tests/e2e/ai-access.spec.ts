import type { Page } from "@playwright/test";

import {
  revokeAllAccessTokens,
  topUpActiveAccessTokens,
} from "../support/db/access-tokens";
import { BACKEND_TAG } from "../support/env";
import { expect, test, users } from "../support/fixtures";
import type { App } from "../support/fixtures";
import { ConfirmDialog, expectToast, row } from "../support/pages/common";
import { uid } from "../support/users";

// AI assistant access (docs/design/mcp-access-tokens.md, ADR-0010). Needs
// MCP_ENABLED=true on the server, which playwright.config.ts sets. The in-app
// switch is org-wide state, so every test that depends on it lives in this
// serial block.

const SETTINGS = "/settings/ai-access";
const TOKENS = "/profile/access-tokens";
const TOKEN_PATTERN = /^hrm_pat_([a-z2-7]{8})_[A-Za-z0-9_-]{43}$/;

/** Resolves when the next server action posted from `path` has finished. */
function actionDone(page: Page, path: string) {
  return page
    .waitForResponse(
      (res) =>
        res.request().method() === "POST" &&
        res.request().headers()["next-action"] !== undefined &&
        new URL(res.url()).pathname === path,
    )
    .then((res) => res.finished());
}

async function setMcp(hr: App, on: boolean) {
  const { page } = hr;
  await page.goto(SETTINGS);
  const state = page.getByText(/^AI assistant access is turned (on|off)\./);
  await expect(state).toBeVisible();
  const isOn = (await state.innerText()).includes("turned on");
  if (isOn === on) return;

  const label = on ? "Turn on" : "Turn off";
  await page.getByRole("button", { name: label, exact: true }).click();
  const dialog = new ConfirmDialog(page);
  await dialog.expectOpen(`${label} AI assistant access?`);
  const done = actionDone(page, SETTINGS);
  await dialog.confirm(label);
  await done;
  await expectToast(page, `AI assistant access turned ${on ? "on" : "off"}`);
  await expect(
    page.getByText(`AI assistant access is turned ${on ? "on" : "off"}.`),
  ).toBeVisible();
}

function counter(page: Page) {
  return page.getByTestId("token-counter");
}

test.describe("AI assistant access", { tag: BACKEND_TAG }, () => {
  test.describe.configure({ mode: "serial" });

  // Retries re-run the whole block: start John with no active tokens.
  test.beforeAll(async () => {
    await revokeAllAccessTokens(users.john.username);
  });

  test("while switched off in-app, tokens can be viewed but not created", async ({
    hr,
    as,
  }) => {
    await setMcp(hr, false);
    const john = await as(users.john);
    await john.page.goto(TOKENS);
    await expect(
      john.page.getByText("AI assistant access is turned off", { exact: true }),
    ).toBeVisible();
    await expect(
      john.page.getByRole("button", { name: "Create token" }),
    ).toHaveCount(0);
    await expect(
      john.page.getByRole("link", { name: "Create token" }),
    ).toHaveCount(0);

    await john.page.goto(`${TOKENS}/new`);
    await expect(
      john.page.getByText("AI assistant access is turned off", { exact: true }),
    ).toBeVisible();
    await expect(
      john.page.getByRole("form", { name: "Create access token" }),
    ).toHaveCount(0);
  });

  test("HR admin turns AI assistant access on", async ({ hr }) => {
    await setMcp(hr, true);
    await expect(hr.page.getByText("On", { exact: true })).toBeVisible();
  });

  test("employee creates a read-only token and sees it only once", async ({
    as,
    baseURL,
  }) => {
    const john = await as(users.john);
    const { page } = john;
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: baseURL,
      });

    await john.shell.chooseFromUserMenu("AI assistant access");
    await expect(page).toHaveURL(TOKENS);
    await page.getByRole("link", { name: "Create token" }).first().click();
    await expect(page).toHaveURL(`${TOKENS}/new`);

    const name = uid("Laptop");
    const form = page.getByRole("form", { name: "Create access token" });
    await form.getByLabel("Token name").fill(name);
    await expect(form.getByLabel("Read only")).toBeChecked();
    await expect(
      form.getByText("The assistant can act without asking you."),
    ).toHaveCount(0);
    await expect(
      form.getByText("Your data will leave this system"),
    ).toBeVisible();

    const created = actionDone(page, `${TOKENS}/new`);
    await form.getByRole("button", { name: "Create token" }).click();
    await created;

    await expect(
      page.getByRole("heading", { level: 1, name: "Token created" }),
    ).toBeFocused();
    const secret = (
      await page.locator("code", { hasText: "hrm_pat_" }).first().innerText()
    ).trim();
    const match = TOKEN_PATTERN.exec(secret);
    expect(match, `token format: ${secret}`).not.toBeNull();
    const prefix = `hrm_pat_${match![1]}`;
    await expect(
      page.getByText(`Authorization: Bearer ${secret}`),
    ).toBeVisible();
    const endpoint = page.getByText(/\/api\/mcp$/);
    await expect(endpoint).toBeVisible();
    const url = (await endpoint.innerText()).trim();

    // Claude Code tab: the documented `claude mcp add` command, filled in.
    await expect(
      page.getByRole("tab", { name: "Any MCP client" }),
    ).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Claude Code" }).click();
    const command = `claude mcp add --transport http hr-system ${url} --header "Authorization: Bearer ${secret}"`;
    await expect(page.getByText(command, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Copy terminal command" }).click();
    await expect(
      page.getByRole("button", { name: "Terminal command copied" }),
    ).toBeFocused();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      command,
    );
    await page.getByRole("tab", { name: "Any MCP client" }).click();

    const copy = page.getByRole("button", { name: "Copy access token" });
    await copy.click();
    await expect(
      page.getByRole("button", { name: "Access token copied" }),
    ).toBeFocused();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      secret,
    );

    await page.getByRole("button", { name: "Done" }).click();
    await expect(page).toHaveURL(TOKENS);
    await expectToast(page, "Token created");
    const tokenRow = row(page, name);
    await expect(tokenRow).toContainText(prefix);
    await expect(tokenRow).toContainText("Read only");
    await expect(tokenRow).toContainText("Active");
    await expect(page.getByText(secret)).toHaveCount(0);

    // Shown once: coming back to the form never shows it again.
    await page.goto(`${TOKENS}/new`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Create access token" }),
    ).toBeVisible();
    await expect(page.getByText(secret)).toHaveCount(0);
  });

  test("leaving the reveal without copying asks first", async ({ as }) => {
    const john = await as(users.john);
    const { page } = john;
    await page.goto(`${TOKENS}/new`);
    const form = page.getByRole("form", { name: "Create access token" });
    await form.getByLabel("Token name").fill(uid("No copy"));
    const created = actionDone(page, `${TOKENS}/new`);
    await form.getByRole("button", { name: "Create token" }).click();
    await created;
    await expect(
      page.getByRole("heading", { level: 1, name: "Token created" }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Done" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(
      dialog.getByRole("heading", { name: "Leave without copying the token?" }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Stay and copy" }),
    ).toBeFocused();
    await dialog.getByRole("button", { name: "Leave anyway" }).click();
    await expect(page).toHaveURL(TOKENS);
  });

  test("the counter caps at 10 active tokens and revoking frees a slot", async ({
    as,
  }) => {
    const prefix = uid("Seeded");
    await topUpActiveAccessTokens(users.john.username, 10, prefix);
    const john = await as(users.john);
    const { page } = john;

    await page.goto(TOKENS);
    await expect(counter(page)).toHaveText(
      "10 of 10 active tokens. Revoke one to create another.",
    );
    const create = page.getByRole("button", { name: "Create token" });
    await expect(create).toHaveAttribute("aria-disabled", "true");
    await expect(create).toHaveAccessibleDescription(
      /Revoke one to create another/,
    );

    await page.goto(`${TOKENS}/new`);
    await expect(
      page.getByText("You already have 10 active tokens. Revoke one first."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Create token" }),
    ).toBeDisabled();

    await page.goto(TOKENS);
    const target = row(page, prefix).first();
    const name = (await target.getByRole("cell").first().innerText()).trim();
    await target.getByRole("button", { name: `Revoke token ${name}` }).click();
    const dialog = new ConfirmDialog(page);
    await dialog.expectOpen(`Revoke "${name}"?`);
    const revoked = actionDone(page, TOKENS);
    await dialog.confirm("Revoke token");
    await revoked;
    await expectToast(page, "Token revoked");

    await expect(counter(page)).toHaveText("9 of 10 active tokens");
    await expect(row(page, name)).toContainText(/Revoked \d{1,2} \w{3} \d{4}/);
    await expect(
      row(page, name).getByRole("button", { name: /Revoke/ }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Create token" }),
    ).toBeVisible();
  });

  test("on a phone, tokens are listed as cards instead of a table", async ({
    as,
  }) => {
    const john = await as(users.john);
    const { page } = john;
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(TOKENS);

    await expect(page.getByRole("table")).toHaveCount(0);
    const cards = page.getByRole("list", { name: "Your access tokens" });
    await expect(cards).toBeVisible();
    const card = cards
      .getByRole("listitem")
      .filter({ hasText: "Seeded" })
      .filter({ hasText: "Active" })
      .first();
    const name = (
      await card.getByRole("heading", { level: 2 }).innerText()
    ).trim();
    await expect(card.getByText("Last used")).toBeVisible();
    await expect(card.getByText("Expires")).toBeVisible();
    const revoke = card.getByRole("button", { name: `Revoke token ${name}` });
    await expect(revoke).toBeVisible();
    expect((await revoke.boundingBox())!.width).toBeGreaterThan(250);
    // The page itself doesn't scroll sideways.
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });

  test("HR admin sees everyone's tokens and revokes another user's token", async ({
    hr,
    as,
  }) => {
    const john = await as(users.john);
    await john.page.goto(TOKENS);
    const target = row(john.page, "Seeded")
      .filter({ hasText: "Active" })
      .first();
    const name = (await target.getByRole("cell").first().innerText()).trim();

    const { page } = hr;
    await page.goto(SETTINGS);
    await page.getByLabel("Filter by owner or token name").fill(name);
    const hrRow = row(page, name);
    await expect(hrRow).toHaveCount(1);
    await expect(hrRow).toContainText(users.john.username);
    // Owner shows the account's display name, linked to the employee.
    const ownerLink = hrRow.getByRole("link", {
      name: new RegExp(users.john.firstName),
    });
    await expect(ownerLink).toHaveAttribute(
      "href",
      `/employees/${users.john.employeeId}`,
    );
    const owner = (await ownerLink.innerText()).trim();
    await hrRow
      .getByRole("button", { name: `Revoke ${owner}'s token ${name}` })
      .click();
    const dialog = new ConfirmDialog(page);
    await dialog.expectOpen(`Revoke ${owner}'s token "${name}"?`);
    await expect(dialog.root).toContainText("recorded in the audit log");
    const revoked = actionDone(page, SETTINGS);
    await dialog.confirm("Revoke token");
    await revoked;
    await expectToast(page, "Token revoked");

    // Leaves the Active view; still listed under All.
    await expect(hrRow).toHaveCount(0);
    await page.getByLabel("Show").selectOption("all");
    await expect(row(page, name)).toContainText("Revoked");

    await john.page.reload();
    await expect(row(john.page, name)).toContainText("Revoked");
  });

  test("HR admin turns AI assistant access off again", async ({ hr, as }) => {
    await setMcp(hr, false);
    const john = await as(users.john);
    await john.page.goto(TOKENS);
    await expect(
      john.page.getByText("AI assistant access is turned off", { exact: true }),
    ).toBeVisible();
    // Switching off doesn't revoke: active tokens are still listed as such.
    await expect(
      row(john.page, "Seeded").filter({ hasText: "Active" }).first(),
    ).toBeVisible();
  });
});
