"use client";

import { CircleAlertIcon, DownloadIcon } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import {
  EXPORT_ENTITIES,
  type ExportEntity,
  type ExportFormat,
} from "@/contracts/data";
import { saveBlob } from "@/components/data-import/api";
import { exportUrl, fileNameFrom } from "@/components/data-import/import-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { FieldLegend, FieldSet } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

const ENTITY_LABELS: Record<ExportEntity, string> = {
  all: "Everything",
  employees: "Employees",
  departments: "Departments",
  positions: "Positions",
  leave: "Leave history",
};

const EXPORT_FAILED = "The export couldn't be prepared. Try again.";

/** W9 export card: downloads through GET /api/data/export. */
export function ExportCard() {
  const id = useId();
  const [entity, setEntity] = useState<ExportEntity>("all");
  const [format, setFormat] = useState<ExportFormat>("csv");
  const [includeTerminated, setIncludeTerminated] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setPending(true);
    setError(null);
    try {
      const response = await fetch(
        exportUrl(format, entity, includeTerminated),
        { credentials: "same-origin", cache: "no-store" },
      );
      if (!response.ok) {
        let message = EXPORT_FAILED;
        if (response.status === 401) {
          message = "Your session has ended. Sign in again to continue.";
        } else if (response.status === 403) {
          message = "You don't have permission to export data.";
        }
        setError(message);
        return;
      }
      const ext = format === "json" ? "json" : entity === "all" ? "zip" : "csv";
      const name = fileNameFrom(
        response.headers.get("content-disposition"),
        `hr-export.${ext}`,
      );
      saveBlob(await response.blob(), name);
      toast.success("Export ready");
    } catch {
      setError(EXPORT_FAILED);
    } finally {
      setPending(false);
    }
  }

  const formats: { value: ExportFormat; label: string }[] = [
    { value: "csv", label: entity === "all" ? "CSV (ZIP)" : "CSV" },
    { value: "json", label: "JSON" },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Export</h2>
        </CardTitle>
        <CardDescription>Download a copy of your data.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-entity`}>What to export</Label>
          <NativeSelect
            id={`${id}-entity`}
            value={entity}
            onChange={(e) => setEntity(e.target.value as ExportEntity)}
            className="w-full"
          >
            {EXPORT_ENTITIES.map((e) => (
              <NativeSelectOption key={e} value={e}>
                {ENTITY_LABELS[e]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>

        <FieldSet>
          <FieldLegend variant="label">Format</FieldLegend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {formats.map((f) => (
              <div key={f.value} className="flex min-h-9 items-center gap-2">
                <input
                  type="radio"
                  id={`${id}-${f.value}`}
                  name="format"
                  value={f.value}
                  checked={format === f.value}
                  onChange={() => setFormat(f.value)}
                  className="size-4 accent-primary"
                />
                <label htmlFor={`${id}-${f.value}`} className="text-sm">
                  {f.label}
                </label>
              </div>
            ))}
          </div>
        </FieldSet>

        {entity !== "departments" && entity !== "positions" && (
          <div className="flex min-h-9 items-center gap-2">
            <input
              type="checkbox"
              id={`${id}-terminated`}
              checked={includeTerminated}
              onChange={(e) => setIncludeTerminated(e.target.checked)}
              className="size-4 accent-primary"
            />
            <label htmlFor={`${id}-terminated`} className="text-sm">
              Include terminated employees
            </label>
          </div>
        )}

        {error && (
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div>
          <Button
            size="lg"
            onClick={download}
            disabled={pending}
            className="w-full sm:w-auto"
          >
            <DownloadIcon aria-hidden="true" />
            {pending
              ? "Preparing…"
              : `Download export (${format === "json" ? "JSON" : entity === "all" ? "ZIP" : "CSV"})`}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
