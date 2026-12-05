import type { Metadata } from "next";

import { Role, requireRole } from "@/auth";

import { ImportWizard } from "./_components/import-wizard";

export const metadata: Metadata = { title: "Import data" };

export default async function ImportEmployeesPage() {
  await requireRole(Role.HR_ADMIN, { onFail: "redirect" });
  return <ImportWizard />;
}
