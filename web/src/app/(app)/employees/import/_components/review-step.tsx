"use client";

import {
  CircleAlertIcon,
  CircleCheckIcon,
  DownloadIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useId, useState, type RefObject } from "react";
import { cn } from "cn";

import type { ActionResult } from "@/contracts/common";
import type {
  CommitImportResult,
  ImportExistingMode,
  ImportOptions,
  ImportReport,
  ImportRowReport,
  ImportUnknownOrgMode,
} from "@/contracts/data";
import { ConfirmActionDialog } from "@/components/common/confirm-action-dialog";
import { StatusPill } from "@/components/common/status-badges";
import { commitImport, saveText } from "@/components/data-import/api";
import {
  NETWORK_ERROR,
  REVIEW_FILTERS,
  REVIEW_FILTER_LABELS,
  canConfirm,
  confirmSummary,
  filterCounts,
  filterRows,
  importableCount,
  outcomeText,
  plural,
  type ReviewFilter,
} from "@/components/data-import/import-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FieldLegend, FieldSet } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";

import { CancelLink, StepActions, StepHeading } from "./upload-step";

type Committed = Extract<CommitImportResult, { status: "committed" }>;

const COMMIT_MESSAGES: Partial<Record<string, string>> = {
  INTERNAL:
    "The import stopped. No changes were saved. Try again; if it keeps failing, contact your administrator.",
};

function RadioChoice<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
  disabled,
}: {
  legend: string;
  name: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <FieldSet>
      <FieldLegend variant="label">{legend}</FieldLegend>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-x-6">
        {options.map((o) => (
          <div key={o.value} className="flex min-h-9 items-center gap-2">
            <input
              type="radio"
              id={`${id}-${o.value}`}
              name={name}
              value={o.value}
              checked={value === o.value}
              disabled={disabled}
              onChange={() => onChange(o.value)}
              className="size-4 accent-primary"
            />
            <label htmlFor={`${id}-${o.value}`} className="text-sm">
              {o.label}
            </label>
          </div>
        ))}
      </div>
    </FieldSet>
  );
}

function Tile({
  count,
  label,
  tone,
}: {
  count: number;
  label: string;
  tone?: "danger" | "warning";
}) {
  return (
    <div
      className={cn(
        "flex flex-col rounded-lg border p-3",
        tone === "danger" &&
          count > 0 &&
          "border-destructive/40 bg-destructive/5",
        tone === "warning" && count > 0 && "border-warning/40 bg-warning/5",
      )}
    >
      <span className="text-2xl font-semibold tabular-nums">
        {count.toLocaleString("en-GB")}
      </span>
      <span className="text-sm text-muted-foreground">{label}</span>
    </div>
  );
}

function RowDetails({ row }: { row: ImportRowReport }) {
  return (
    <div className="flex flex-col gap-1">
      {row.problems.length > 0 ? (
        <ul className="flex flex-col gap-0.5">
          {row.problems.map((p, i) => (
            <li key={i} className="text-destructive">
              {p.message}
            </li>
          ))}
        </ul>
      ) : (
        <span>{outcomeText(row)}</span>
      )}
      {row.warnings.length > 0 && (
        <ul className="flex flex-col gap-0.5">
          {row.warnings.map((w, i) => (
            <li key={i} className="flex items-start gap-1.5">
              <StatusPill tone="warning">Warning</StatusPill>
              <span>{w}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** W3: dry-run results, the per-file choices, then the W4 confirm dialog. */
export function ReviewStep(props: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  file: File;
  report: ImportReport | null;
  checking: boolean;
  error: string | null;
  stale: boolean;
  filter: ReviewFilter;
  onFilter: (filter: ReviewFilter, announcement: string) => void;
  existing: ImportExistingMode;
  onExisting: (mode: ImportExistingMode) => void;
  unknownOrg: ImportUnknownOrgMode;
  onUnknownOrg: (mode: ImportUnknownOrgMode) => void;
  skipInvalid: boolean;
  onSkipInvalid: (skip: boolean) => void;
  options: ImportOptions;
  onRetry: () => void;
  onConfirmOpen: (open: boolean) => void;
  onStale: (report: ImportReport) => void;
  onCommitted: (result: Committed) => void;
  onBack: () => void;
  onReupload: () => void;
}) {
  const { headingRef, report, error, stale } = props;

  return (
    <Card>
      <CardContent className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <StepHeading headingRef={headingRef}>Check your data</StepHeading>
          <p className="text-sm text-muted-foreground">
            Nothing has been saved yet.
          </p>
        </div>

        {stale && (
          <Alert>
            <RefreshCwIcon aria-hidden="true" />
            <AlertTitle>
              Data changed since you checked this file. We checked it again.
            </AlertTitle>
            <AlertDescription>
              Someone changed employees, departments or positions while you were
              reviewing. Nothing was imported. Review the new results below,
              then confirm again.
            </AlertDescription>
          </Alert>
        )}

        {error ? (
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden="true" />
            <AlertTitle>We couldn&apos;t check your file</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
            <div className="col-start-2 pt-2">
              <Button variant="outline" size="sm" onClick={props.onRetry}>
                Try again
              </Button>
            </div>
          </Alert>
        ) : !report ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <p className="text-sm">Checking your file…</p>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-18" />
              ))}
            </div>
          </div>
        ) : (
          <ReviewBody {...props} report={report} />
        )}

        {(!report || error) && (
          <StepActions>
            <Button variant="outline" size="lg" onClick={props.onBack}>
              Back
            </Button>
            <CancelLink />
          </StepActions>
        )}
      </CardContent>
    </Card>
  );
}

function ReviewBody({
  file,
  report,
  filter,
  onFilter,
  existing,
  onExisting,
  unknownOrg,
  onUnknownOrg,
  skipInvalid,
  onSkipInvalid,
  checking,
  options,
  onConfirmOpen,
  onStale,
  onCommitted,
  onBack,
  onReupload,
}: Parameters<typeof ReviewStep>[0] & { report: ImportReport }) {
  const id = useId();
  // The page resets when the filter or the report changes.
  const pageKey = `${filter}:${report.fingerprint}`;
  const [paging, setPaging] = useState({ key: pageKey, page: 1 });
  const page = paging.key === pageKey ? paging.page : 1;
  const setPage = (next: number) => setPaging({ key: pageKey, page: next });
  const [committing, setCommitting] = useState(false);
  const counts = filterCounts(report);
  const view = filterRows(report.rows, filter, page);
  const existingCount = counts.existing;
  const newOrg = report.newDepartments.length + report.newPositions.length;
  const importable = importableCount(report);
  // While a changed choice is re-checked, the report on screen is out of date.
  const allowed = !checking && canConfirm(report, skipInvalid);
  const blockedId = `${id}-blocked`;

  // Leaving while the commit runs (spec §7): warn.
  useEffect(() => {
    if (!committing) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [committing]);

  async function commit(): Promise<ActionResult<CommitImportResult>> {
    setCommitting(true);
    const res = await commitImport(file, {
      ...options,
      skipInvalidRows: skipInvalid,
      expectedFingerprint: report.fingerprint,
    });
    setCommitting(false);
    if (res.ok) return res;
    let message = COMMIT_MESSAGES[res.error.code] ?? res.error.message;
    if (res.error.message === NETWORK_ERROR) {
      message =
        "We couldn't reach the server, so we don't know if the import finished. Check the employee list before you try again.";
    } else if (res.error.fieldErrors?.file?.length) {
      message = res.error.fieldErrors.file.join(" ");
    }
    return { ok: false, error: { ...res.error, message } };
  }

  const summary = confirmSummary(report, skipInvalid);
  const blockedReason = checking
    ? "Checking your file again with the new choice…"
    : importable === 0
      ? report.counts.error === 0
        ? 'Every row matches an existing employee. Choose "Update them" or upload a different file.'
        : "No row can be imported. Fix the errors in your file and upload it again."
      : !allowed
        ? "Fix the rows with errors and upload the file again, or choose to import the valid rows and skip the rest."
        : null;

  return (
    <>
      <div
        className={cn(
          "grid grid-cols-2 gap-3 md:grid-cols-4",
          checking && "opacity-60",
        )}
        aria-busy={checking || undefined}
        data-testid="count-tiles"
      >
        <Tile count={counts.new} label="new" />
        <Tile count={existingCount} label="existing" />
        <Tile
          count={counts.error}
          label={counts.error === 1 ? "error" : "errors"}
          tone="danger"
        />
        <Tile
          count={counts.warning}
          label={counts.warning === 1 ? "warning" : "warnings"}
          tone="warning"
        />
      </div>

      {report.counts.error === 0 && importable > 0 && (
        <p className="flex items-center gap-2 text-sm">
          <CircleCheckIcon aria-hidden="true" className="size-4 text-success" />
          {report.counts.skipExisting === 0
            ? `All ${plural(report.totalRows, "row")} are ready to import.`
            : `${plural(importable, "row")} ready to import. ${plural(report.counts.skipExisting, "existing employee")} will be left as they are.`}
        </p>
      )}

      {(newOrg > 0 || unknownOrg === "error") && (
        <section className="flex flex-col gap-3 rounded-lg border p-3">
          <h3 className="font-medium">
            New departments and positions ({newOrg})
          </h3>
          {newOrg > 0 && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              {report.newDepartments.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Departments</dt>
                  <dd>{report.newDepartments.join(", ")}</dd>
                </>
              )}
              {report.newPositions.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Positions</dt>
                  <dd>{report.newPositions.join(", ")}</dd>
                </>
              )}
            </dl>
          )}
          <RadioChoice
            legend="Departments and positions that don't exist yet"
            name="unknownOrg"
            value={unknownOrg}
            onChange={onUnknownOrg}
            options={[
              { value: "create", label: "Create them" },
              { value: "error", label: "Treat as errors" },
            ]}
          />
        </section>
      )}

      {(existingCount > 0 || existing === "update") && (
        <section className="flex flex-col gap-3 rounded-lg border p-3">
          <h3 className="font-medium">
            People who already exist ({existingCount})
          </h3>
          <RadioChoice
            legend="People who already exist"
            name="existing"
            value={existing}
            onChange={onExisting}
            options={[
              { value: "skip", label: "Skip them" },
              {
                value: "update",
                label: "Update them with values from the file",
              },
            ]}
          />
          <p className="text-sm text-muted-foreground">
            Empty cells in your file never erase existing data.
          </p>
        </section>
      )}

      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-filter`}>Show</Label>
            <NativeSelect
              id={`${id}-filter`}
              value={filter}
              onChange={(e) => {
                const next = e.target.value as ReviewFilter;
                onFilter(
                  next,
                  `Showing ${REVIEW_FILTER_LABELS[next].toLowerCase()}: ${plural(counts[next], "row")}.`,
                );
              }}
              className="w-full sm:w-48"
            >
              {REVIEW_FILTERS.map((f) => (
                <NativeSelectOption key={f} value={f}>
                  {REVIEW_FILTER_LABELS[f]} ({counts[f]})
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          {report.errorReportCsv && (
            <Button
              variant="outline"
              size="lg"
              onClick={() =>
                saveText(report.errorReportCsv!, "import-errors.csv")
              }
            >
              <DownloadIcon aria-hidden="true" />
              Download error report (CSV)
            </Button>
          )}
        </div>

        {view.total === 0 ? (
          <p className="rounded-lg border p-4 text-sm text-muted-foreground">
            No rows to show for this filter.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm" data-testid="review-table">
              <caption className="sr-only">
                Rows in your file: {REVIEW_FILTER_LABELS[filter]},{" "}
                {plural(view.total, "row")}, showing {view.from} to {view.to}.{" "}
                {counts.new} new, {counts.existing} existing, {counts.error}{" "}
                with errors, {counts.warning} with warnings.
              </caption>
              <thead className="border-b bg-muted/50">
                <tr>
                  <th
                    scope="col"
                    className="h-10 w-16 px-3 text-left font-medium"
                  >
                    Row
                  </th>
                  <th
                    scope="col"
                    className="hidden h-10 px-3 text-left font-medium md:table-cell"
                  >
                    Name
                  </th>
                  <th scope="col" className="h-10 px-3 text-left font-medium">
                    {filter === "error" ? "Problem" : "Details"}
                  </th>
                </tr>
              </thead>
              <tbody>
                {view.rows.map((row) => (
                  <tr
                    key={row.row}
                    className="border-b align-top last:border-0"
                  >
                    <td className="px-3 py-2 tabular-nums">{row.row}</td>
                    <td className="hidden px-3 py-2 md:table-cell">
                      {row.name ?? (
                        <span className="text-muted-foreground">(blank)</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <RowDetails row={row} />
                      <span className="mt-1 block text-xs text-muted-foreground md:hidden">
                        {row.name ?? "(blank)"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {view.total > 0 && (
          <nav
            aria-label="Review table pages"
            className="flex flex-wrap items-center justify-between gap-2 text-sm"
          >
            <span className="text-muted-foreground">
              Showing {view.from}–{view.to} of {view.total}
            </span>
            {view.pageCount > 1 && (
              <span className="flex gap-2">
                <Button
                  variant="outline"
                  size="lg"
                  disabled={view.page <= 1}
                  onClick={() => setPage(view.page - 1)}
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="lg"
                  disabled={view.page >= view.pageCount}
                  onClick={() => setPage(view.page + 1)}
                >
                  Next
                </Button>
              </span>
            )}
          </nav>
        )}
      </section>

      {report.counts.error > 0 && importable > 0 && (
        <div className="flex min-h-9 items-center gap-2">
          <input
            type="checkbox"
            id={`${id}-skip`}
            checked={skipInvalid}
            onChange={(e) => onSkipInvalid(e.target.checked)}
            className="size-4 accent-primary"
          />
          <label htmlFor={`${id}-skip`} className="text-sm">
            Import the valid rows and skip rows with errors
          </label>
        </div>
      )}

      {blockedReason && (
        <p id={blockedId} className="text-sm text-muted-foreground">
          {blockedReason}
        </p>
      )}

      <StepActions>
        <Button variant="outline" size="lg" onClick={onBack}>
          Back
        </Button>
        <Button variant="outline" size="lg" onClick={onReupload}>
          Re-upload fixed file
        </Button>
        <ConfirmActionDialog<CommitImportResult>
          triggerLabel="Next: confirm"
          triggerVariant="default"
          triggerSize="lg"
          triggerDisabled={!allowed}
          triggerDescribedBy={blockedReason ? blockedId : undefined}
          onOpenChange={onConfirmOpen}
          title={`Import ${plural(importable, "employee")}?`}
          description={
            <div className="flex flex-col gap-2">
              <p>This will:</p>
              <ul className="ml-4 list-disc">
                {summary.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <p>
                You can&apos;t undo an import. No login accounts are created.
              </p>
              {committing && (
                <div className="flex flex-col gap-1.5 pt-1">
                  <div
                    role="progressbar"
                    aria-label="Importing"
                    className="h-2 overflow-hidden rounded-full bg-muted"
                  >
                    <div className="h-full w-1/3 rounded-full bg-primary motion-safe:animate-pulse" />
                  </div>
                  <p>Keep this page open. This usually takes under a minute.</p>
                </div>
              )}
            </div>
          }
          confirmLabel={`Import ${plural(importable, "employee")}`}
          pendingLabel="Importing…"
          onConfirm={commit}
          onSuccess={(data) => {
            if (data.status === "stale") onStale(data.report);
            else onCommitted(data);
          }}
        />
        <CancelLink />
      </StepActions>
    </>
  );
}
