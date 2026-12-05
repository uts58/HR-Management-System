import { DownloadIcon, UploadIcon } from "lucide-react";
import type { Metadata } from "next";

import { Role, requireRole } from "@/auth";
import { DATA_ROUTES } from "@/contracts/data";
import { PageHeader } from "@/components/common/page-header";
import { ButtonLink } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

import { ExportCard } from "./export-card";

export const metadata: Metadata = { title: "Import and export" };

/** W9: import launcher and the export card. */
export default async function DataPage() {
  await requireRole(Role.HR_ADMIN, { onFail: "redirect" });

  return (
    <>
      <PageHeader
        title="Import and export"
        description="Bring employees in from a spreadsheet, or download a copy of your data."
        breadcrumbs={[
          { label: "Dashboard", href: "/dashboard" },
          { label: "Import and export" },
        ]}
      />
      <div className="grid items-start gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Import</h2>
            </CardTitle>
            <CardDescription>
              Add employees, with their departments and positions, from a CSV
              file. Nothing is saved until you confirm.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col items-start gap-3">
            <ButtonLink href="/employees/import" size="lg">
              <UploadIcon aria-hidden="true" />
              Start import
            </ButtonLink>
            <a
              href={DATA_ROUTES.template}
              download
              className="inline-flex items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              <DownloadIcon aria-hidden="true" className="size-4" />
              Template: Employees (CSV)
            </a>
          </CardContent>
        </Card>
        <ExportCard />
      </div>
    </>
  );
}
