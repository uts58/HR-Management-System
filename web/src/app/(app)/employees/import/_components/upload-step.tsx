"use client";

import { DownloadIcon, FileSpreadsheetIcon, XIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { cn } from "cn";

import { DATA_ROUTES, type ImportAnalysis } from "@/contracts/data";
import {
  checkFile,
  formatBytes,
  plural,
} from "@/components/data-import/import-state";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FieldError } from "@/components/ui/field";
import { Label } from "@/components/ui/label";

export function StepHeading({
  headingRef,
  children,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  children: string;
}) {
  return (
    <h2
      ref={headingRef}
      tabIndex={-1}
      className="font-heading text-lg font-semibold outline-none"
    >
      {children}
    </h2>
  );
}

/** Back / Next / Cancel row; stacks full width on mobile (spec §7). */
export function StepActions({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 pt-2 sm:flex-row sm:flex-wrap [&>*]:w-full sm:[&>*]:w-auto">
      {children}
    </div>
  );
}

export function CancelLink() {
  return (
    <ButtonLink variant="ghost" href="/data" size="lg">
      Cancel
    </ButtonLink>
  );
}

/** W1: choose the file. The drop zone is an enhancement over the real input. */
export function UploadStep({
  headingRef,
  file,
  analysis,
  analyzing,
  error,
  onFile,
  onNext,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  file: File | null;
  analysis: ImportAnalysis | null;
  analyzing: boolean;
  error: string | null;
  onFile: (file: File | null, error: string | null) => void;
  onNext: () => void;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  // A file error moves focus to the field (spec §8 criterion 3).
  useEffect(() => {
    if (error) inputRef.current?.focus();
  }, [error]);

  function take(next: File | undefined) {
    if (!next) return;
    onFile(next, checkFile(next));
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <StepHeading headingRef={headingRef}>Upload</StepHeading>
          <p className="text-sm text-muted-foreground">
            Employees, with their departments and positions.
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-file`}>CSV file</Label>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              take(e.dataTransfer.files[0]);
            }}
            className={cn(
              "flex flex-col gap-2 rounded-lg sm:border sm:border-dashed sm:p-6",
              dragging && "border-primary bg-primary/5",
              error && "sm:border-destructive",
            )}
          >
            <p className="hidden text-sm sm:block" aria-hidden="true">
              Drag a .csv file here, or choose one.
            </p>
            <input
              ref={inputRef}
              id={`${id}-file`}
              type="file"
              accept=".csv,text/csv"
              aria-describedby={error ? `${hintId} ${errorId}` : hintId}
              aria-invalid={error ? true : undefined}
              onChange={(e) => {
                take(e.target.files?.[0]);
                e.target.value = "";
              }}
              className="rounded-lg text-sm file:mr-3 file:h-9 file:rounded-lg file:border file:border-border file:bg-background file:px-3 file:text-sm file:font-medium hover:file:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            />
            <p id={hintId} className="text-sm text-muted-foreground">
              UTF-8, up to 5 MB and 5,000 rows.
            </p>
          </div>
          {error && <FieldError id={errorId}>{error}</FieldError>}
          {file && !error && (
            <div
              className="flex flex-wrap items-center gap-2 rounded-lg border p-2 text-sm"
              data-testid="chosen-file"
            >
              <FileSpreadsheetIcon
                aria-hidden="true"
                className="size-4 text-muted-foreground"
              />
              <span className="min-w-0 font-medium break-all">{file.name}</span>
              <span className="text-muted-foreground">
                {analyzing
                  ? "Reading…"
                  : analysis
                    ? `· ${plural(analysis.rowCount, "row")} · ${formatBytes(file.size)}`
                    : `· ${formatBytes(file.size)}`}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto"
                aria-label={`Remove ${file.name}`}
                onClick={() => {
                  onFile(null, null);
                  inputRef.current?.focus();
                }}
              >
                <XIcon aria-hidden="true" />
                Remove
              </Button>
            </div>
          )}
        </div>

        <p className="text-sm">
          Need a starting point?{" "}
          <a
            href={DATA_ROUTES.template}
            download
            className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
          >
            <DownloadIcon aria-hidden="true" className="size-4" />
            Download the template (CSV)
          </a>
        </p>

        <StepActions>
          <Button
            size="lg"
            disabled={!analysis || analyzing || !!error}
            onClick={onNext}
          >
            Next: map columns
          </Button>
          <CancelLink />
        </StepActions>
      </CardContent>
    </Card>
  );
}
