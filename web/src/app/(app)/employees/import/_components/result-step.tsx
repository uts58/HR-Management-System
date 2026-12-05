"use client";

import { CircleCheckIcon, DownloadIcon } from "lucide-react";
import type { RefObject } from "react";

import { saveText } from "@/components/data-import/api";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

import type { CommittedResult } from "./import-wizard";
import { StepActions, StepHeading } from "./upload-step";

/** W6: what the commit did. */
export function ResultStep({
  headingRef,
  result,
  onAgain,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  result: CommittedResult;
  onAgain: () => void;
}) {
  const { created, updated, skipped } = result.counts;
  const createdOrg = [
    result.createdDepartments.length > 0
      ? `departments ${result.createdDepartments.join(", ")}`
      : null,
    result.createdPositions.length > 0
      ? `positions ${result.createdPositions.join(", ")}`
      : null,
  ].filter(Boolean);

  return (
    <Card>
      <CardContent className="flex flex-col gap-5">
        <StepHeading headingRef={headingRef}>Import complete</StepHeading>
        <Alert role={undefined} className="border-success/40 bg-success/5">
          <CircleCheckIcon aria-hidden="true" className="text-success" />
          <AlertTitle data-testid="import-result">
            {created.toLocaleString("en-GB")} added ·{" "}
            {updated.toLocaleString("en-GB")} updated ·{" "}
            {skipped.toLocaleString("en-GB")} skipped
          </AlertTitle>
          <AlertDescription className="text-foreground">
            {createdOrg.length > 0 && <p>Created: {createdOrg.join("; ")}.</p>}
            <p>
              No login accounts were created. Give someone a login from their
              employee page.
            </p>
          </AlertDescription>
        </Alert>
        {result.skippedCsv && (
          <div>
            <Button
              variant="outline"
              size="lg"
              onClick={() =>
                saveText(result.skippedCsv!, "import-skipped-rows.csv")
              }
            >
              <DownloadIcon aria-hidden="true" />
              Download skipped rows (CSV)
            </Button>
            <p className="mt-1 text-sm text-muted-foreground">
              The rows that had errors, as they were in your file, plus an Error
              column. Fix them and import the file again.
            </p>
          </div>
        )}
        <StepActions>
          <ButtonLink href="/employees" size="lg">
            View employees
          </ButtonLink>
          <Button variant="outline" size="lg" onClick={onAgain}>
            Import another file
          </Button>
        </StepActions>
      </CardContent>
    </Card>
  );
}
