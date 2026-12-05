"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type {
  CommitImportResult,
  ImportAnalysis,
  ImportDateFormat,
  ImportExistingMode,
  ImportOptions,
  ImportReport,
  ImportUnknownOrgMode,
} from "@/contracts/data";
import { PageHeader } from "@/components/common/page-header";
import { analyzeImport, dryRunImport } from "@/components/data-import/api";
import {
  defaultFilter,
  initialMapping,
  stepTitle,
  toImportMapping,
  type ImportStepNumber,
  type MappingState,
  type ReviewFilter,
} from "@/components/data-import/import-state";
import { Stepper } from "@/components/data-import/stepper";

import { MapStep } from "./map-step";
import { ResultStep } from "./result-step";
import { ReviewStep } from "./review-step";
import { UploadStep } from "./upload-step";

type Phase = "upload" | "map" | "review" | "result";

export type CommittedResult = Extract<
  CommitImportResult,
  { status: "committed" }
> & { skippedCsv: string | null };

const PHASE_STEP: Record<Phase, ImportStepNumber> = {
  upload: 1,
  map: 2,
  review: 3,
  result: 5,
};

/** Five-step CSV import (spec docs/design/csv-import.md §3). */
export function ImportWizard() {
  const [phase, setPhase] = useState<Phase>("upload");
  const [file, setFile] = useState<File | null>(null);
  const [analysis, setAnalysis] = useState<ImportAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  const [mapping, setMapping] = useState<MappingState>([]);
  const [mapError, setMapError] = useState<string | null>(null);
  const [dateFormat, setDateFormat] = useState<ImportDateFormat>("YYYY-MM-DD");
  const [existing, setExisting] = useState<ImportExistingMode>("skip");
  const [unknownOrg, setUnknownOrg] = useState<ImportUnknownOrgMode>("create");

  const [report, setReport] = useState<ImportReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [filter, setFilter] = useState<ReviewFilter>("error");
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const [result, setResult] = useState<CommittedResult | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const step: ImportStepNumber =
    phase === "review" && confirming ? 4 : PHASE_STEP[phase];

  // Focus the step heading when the step changes (spec §8 criteria 1 and 9).
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);
  useEffect(() => {
    document.title = `${stepTitle(step)} · Import data · HR Management System`;
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    if (step !== 4) headingRef.current?.focus();
  }, [step, phase]);

  const dryRunSeq = useRef(0);
  const runDryRun = useCallback(
    async (options: ImportOptions, target: File) => {
      const seq = ++dryRunSeq.current;
      setChecking(true);
      setCheckError(null);
      setAnnouncement("Checking your file…");
      const res = await dryRunImport(target, options);
      if (seq !== dryRunSeq.current) return;
      setChecking(false);
      if (res.ok) {
        setReport(res.data);
        setFilter(defaultFilter(res.data));
        const { error, warning } = res.data.counts;
        setAnnouncement(
          `Check finished: ${res.data.totalRows} rows, ${error} with errors, ${warning} with warnings.`,
        );
        return;
      }
      const fe = res.error.fieldErrors;
      if (fe?.mapping?.length) {
        setMapError(fe.mapping.join(" "));
        setPhase("map");
      } else if (fe?.file?.length) {
        setFileError(fe.file.join(" "));
        setPhase("upload");
      } else {
        setCheckError(res.error.message);
      }
      setAnnouncement("");
    },
    [],
  );

  const options = (overrides: Partial<ImportOptions> = {}): ImportOptions => ({
    mapping: toImportMapping(mapping),
    dateFormat,
    existing,
    unknownOrg,
    ...overrides,
  });

  async function chooseFile(next: File | null, error: string | null) {
    setFile(next);
    setAnalysis(null);
    setReport(null);
    setStale(false);
    setSkipInvalid(false);
    setMapError(null);
    setFileError(error);
    if (!next || error) return;
    setAnalyzing(true);
    setAnnouncement("Reading your file…");
    const res = await analyzeImport(next);
    setAnalyzing(false);
    if (res.ok) {
      setAnalysis(res.data);
      setMapping(initialMapping(res.data));
      setAnnouncement(`File read: ${res.data.rowCount} rows.`);
    } else {
      setFileError(res.error.fieldErrors?.file?.join(" ") ?? res.error.message);
      setAnnouncement("");
    }
  }

  function goToReview() {
    if (!file) return;
    setStale(false);
    setSkipInvalid(false);
    setMapError(null);
    setReport(null);
    setPhase("review");
    void runDryRun(options(), file);
  }

  /** Back to step 1 with a new file; keeps the choices made so far. */
  function reupload() {
    setPhase("upload");
    setFile(null);
    setAnalysis(null);
    setFileError(null);
    setReport(null);
    setStale(false);
    setSkipInvalid(false);
  }

  function reset() {
    setPhase("upload");
    setFile(null);
    setAnalysis(null);
    setFileError(null);
    setMapping([]);
    setReport(null);
    setResult(null);
    setStale(false);
    setSkipInvalid(false);
    setExisting("skip");
    setUnknownOrg("create");
    setDateFormat("YYYY-MM-DD");
  }

  return (
    <div className="mx-auto w-full max-w-4xl">
      <PageHeader
        title="Import data"
        breadcrumbs={[
          { label: "Import and export", href: "/data" },
          { label: "Import" },
        ]}
      />
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      <p className="mb-2 text-sm text-muted-foreground" data-testid="step-text">
        {stepTitle(step)}
      </p>
      <Stepper current={step} />

      {phase === "upload" && (
        <UploadStep
          headingRef={headingRef}
          file={file}
          analysis={analysis}
          analyzing={analyzing}
          error={fileError}
          onFile={chooseFile}
          onNext={() => setPhase("map")}
        />
      )}
      {phase === "map" && analysis && (
        <MapStep
          headingRef={headingRef}
          analysis={analysis}
          mapping={mapping}
          onMapping={(next) => {
            setMapping(next);
            setMapError(null);
          }}
          dateFormat={dateFormat}
          onDateFormat={setDateFormat}
          serverError={mapError}
          onBack={() => setPhase("upload")}
          onNext={goToReview}
        />
      )}
      {phase === "review" && file && (
        <ReviewStep
          headingRef={headingRef}
          file={file}
          report={report}
          checking={checking}
          error={checkError}
          stale={stale}
          filter={filter}
          onFilter={(next, label) => {
            setFilter(next);
            setAnnouncement(label);
          }}
          existing={existing}
          onExisting={(mode) => {
            setExisting(mode);
            setStale(false);
            void runDryRun(options({ existing: mode }), file);
          }}
          unknownOrg={unknownOrg}
          onUnknownOrg={(mode) => {
            setUnknownOrg(mode);
            setStale(false);
            void runDryRun(options({ unknownOrg: mode }), file);
          }}
          skipInvalid={skipInvalid}
          onSkipInvalid={setSkipInvalid}
          options={options()}
          onRetry={() => void runDryRun(options(), file)}
          onConfirmOpen={setConfirming}
          onStale={(fresh) => {
            setReport(fresh);
            setFilter(defaultFilter(fresh));
            setStale(true);
            setConfirming(false);
            setAnnouncement(
              "Data changed since you checked this file. We checked it again.",
            );
            headingRef.current?.focus();
          }}
          onCommitted={(committed) => {
            setResult({
              ...committed,
              skippedCsv:
                skipInvalid && report?.counts.error
                  ? report.errorReportCsv
                  : null,
            });
            setConfirming(false);
            setPhase("result");
          }}
          onBack={() => setPhase("map")}
          onReupload={reupload}
        />
      )}
      {phase === "result" && result && (
        <ResultStep headingRef={headingRef} result={result} onAgain={reset} />
      )}
    </div>
  );
}
