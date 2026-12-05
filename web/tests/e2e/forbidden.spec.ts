import { BACKEND_TAG } from "../support/env";
import { expect, test, users } from "../support/fixtures";

const FORBIDDEN_HEADING = "You don't have access to this page";

const HR_ONLY_PAGES = [
  "/employees",
  "/employees/new",
  `/employees/${users.raj.employeeId}`,
  `/employees/${users.raj.employeeId}/edit`,
  "/org/departments",
  "/org/positions",
  "/notices",
  "/leave/requests",
  "/leave/all",
  "/appraisals",
  "/appraisals/new",
  "/audit",
  "/settings/ai-access",
  "/data",
  "/employees/import",
];

const OWN_LEAVE_PAGES = ["/leave/apply", "/leave/history"];

test("the /forbidden page explains the refusal and links back to the dashboard", async ({
  employee,
}) => {
  await employee.page.goto("/forbidden");
  await expect(employee.page.getByRole("heading", { level: 1 })).toHaveText(
    FORBIDDEN_HEADING,
  );
  await employee.page
    .getByRole("main")
    .getByRole("link", { name: "Go to dashboard" })
    .click();
  await expect(employee.page).toHaveURL("/dashboard");
});

test.describe("Role enforcement on pages", { tag: BACKEND_TAG }, () => {
  for (const path of HR_ONLY_PAGES) {
    test(`employee opening ${path} is sent to /forbidden`, async ({
      employee,
    }) => {
      await employee.page.goto(path);
      await expect(employee.page).toHaveURL("/forbidden");
      await expect(employee.page.getByRole("heading", { level: 1 })).toHaveText(
        FORBIDDEN_HEADING,
      );
    });
  }

  for (const path of OWN_LEAVE_PAGES) {
    test(`HR admin can open ${path} for their own leave`, async ({ hr }) => {
      await hr.page.goto(path);
      await expect(hr.page).toHaveURL(path);
    });
  }

  test("employee cannot open another employee's profile (legacy IDOR)", async ({
    employee,
  }) => {
    await employee.page.goto(`/employees/${users.raj.employeeId}`);
    await expect(employee.page).toHaveURL("/forbidden");
    await expect(employee.page.getByText("Raj Patel")).toHaveCount(0);
  });
});

// ADR-0012: the data import/export routes, with real cookie sessions.
test.describe("Data import and export routes", { tag: BACKEND_TAG }, () => {
  const ROUTES = [
    ["GET", "/api/data/template"],
    ["GET", "/api/data/export?format=json&entity=departments"],
    ["POST", "/api/data/import/analyze"],
    ["POST", "/api/data/import/dry-run"],
    ["POST", "/api/data/import/commit"],
  ] as const;

  test("are 401 without a session and 403 for an employee", async ({
    playwright,
    baseURL,
    employee,
  }) => {
    const anonymous = await playwright.request.newContext({ baseURL });
    const headers = { origin: baseURL! };
    for (const [method, path] of ROUTES) {
      const anon = await anonymous.fetch(path, { method, headers });
      expect(anon.status(), `${method} ${path}`).toBe(401);
      const emp = await employee.page.request.fetch(path, { method, headers });
      expect(emp.status(), `${method} ${path}`).toBe(403);
    }
    await anonymous.dispose();
  });

  test("serve the template and an export to an HR admin", async ({ hr }) => {
    const template = await hr.page.request.get("/api/data/template");
    expect(template.status()).toBe(200);
    expect(template.headers()["content-type"]).toBe("text/csv; charset=utf-8");
    const exported = await hr.page.request.get(
      "/api/data/export?format=json&entity=departments",
    );
    expect(exported.status()).toBe(200);
    expect(exported.headers()["cache-control"]).toBe("no-store");
  });
});
