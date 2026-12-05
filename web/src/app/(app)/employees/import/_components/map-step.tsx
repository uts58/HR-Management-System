"use client";

import { TriangleAlertIcon } from "lucide-react";
import { useId, type RefObject } from "react";

import {
  IMPORT_DATE_FORMATS,
  IMPORT_FIELD_HEADERS,
  IMPORT_FIELDS,
  IMPORT_REQUIRED_FIELDS,
  type ImportAnalysis,
  type ImportDateFormat,
  type ImportField,
} from "@/contracts/data";
import {
  chooseField,
  columnName,
  columnUsing,
  requiredUnmappedMessage,
  unmappedRequired,
  type ColumnChoice,
  type MappingState,
} from "@/components/data-import/import-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

import { CancelLink, StepActions, StepHeading } from "./upload-step";

const REQUIRED = new Set<ImportField>(IMPORT_REQUIRED_FIELDS);

const DATE_FORMAT_LABELS: Record<ImportDateFormat, string> = {
  "YYYY-MM-DD": "YYYY-MM-DD (2026-04-03)",
  "DD/MM/YYYY": "DD/MM/YYYY (03/04/2026)",
};

/** W2: match file columns to employee fields. */
export function MapStep({
  headingRef,
  analysis,
  mapping,
  onMapping,
  dateFormat,
  onDateFormat,
  serverError,
  onBack,
  onNext,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  analysis: ImportAnalysis;
  mapping: MappingState;
  onMapping: (next: MappingState) => void;
  dateFormat: ImportDateFormat;
  onDateFormat: (format: ImportDateFormat) => void;
  serverError: string | null;
  onBack: () => void;
  onNext: () => void;
}) {
  const id = useId();
  const missing = unmappedRequired(mapping);
  const total = analysis.columns.length;
  const matched = analysis.columns.filter((c) => c.suggestedField).length;
  const missingId = `${id}-missing`;

  return (
    <Card>
      <CardContent className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <StepHeading headingRef={headingRef}>Map columns</StepHeading>
          <p className="text-sm text-muted-foreground">
            {matched === total
              ? `We matched all ${total} columns. Check they're right.`
              : `We matched ${matched} of ${total} columns. Check the rest.`}
          </p>
        </div>

        <table className="w-full text-sm">
          <caption className="sr-only">
            Columns in your file and the field each one is imported as
          </caption>
          <thead className="hidden border-b md:table-header-group">
            <tr>
              <th scope="col" className="h-10 px-2 text-left font-medium">
                Column in your file
              </th>
              <th scope="col" className="h-10 px-2 text-left font-medium">
                Sample value
              </th>
              <th scope="col" className="h-10 px-2 text-left font-medium">
                Import as
              </th>
            </tr>
          </thead>
          <tbody className="flex flex-col gap-3 md:table-row-group">
            {analysis.columns.map((column) => {
              const name = columnName(column.header, column.index);
              const choice = mapping[column.index] ?? null;
              return (
                <tr
                  key={column.index}
                  className="flex flex-col gap-1.5 rounded-lg border p-3 md:table-row md:rounded-none md:border-0 md:border-b md:p-0"
                >
                  <td className="font-medium break-words md:px-2 md:py-2">
                    {name}
                  </td>
                  <td className="text-muted-foreground md:px-2 md:py-2">
                    <span className="md:hidden">Sample: </span>
                    <span className="break-words">
                      {column.samples[0] ?? "(empty)"}
                    </span>
                  </td>
                  <td className="md:px-2 md:py-2">
                    <NativeSelect
                      aria-label={`Import '${name}' as`}
                      value={choice ?? ""}
                      onChange={(e) =>
                        onMapping(
                          chooseField(
                            mapping,
                            column.index,
                            (e.target.value || null) as ColumnChoice,
                          ),
                        )
                      }
                      className="w-full md:w-60"
                    >
                      <NativeSelectOption value="">
                        Choose a field
                      </NativeSelectOption>
                      <NativeSelectOption value="skip">
                        Don&apos;t import
                      </NativeSelectOption>
                      {IMPORT_FIELDS.map((field) => {
                        const usedBy = columnUsing(mapping, field);
                        const other =
                          usedBy >= 0 && usedBy !== column.index
                            ? ` (used by ${columnName(
                                analysis.columns[usedBy]?.header ?? "",
                                usedBy,
                              )})`
                            : "";
                        return (
                          <NativeSelectOption key={field} value={field}>
                            {IMPORT_FIELD_HEADERS[field]}
                            {REQUIRED.has(field) ? " (required)" : ""}
                            {other}
                          </NativeSelectOption>
                        );
                      })}
                    </NativeSelect>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-date`}>Date format</Label>
          <NativeSelect
            id={`${id}-date`}
            aria-describedby={`${id}-date-hint`}
            value={dateFormat}
            onChange={(e) => onDateFormat(e.target.value as ImportDateFormat)}
            className="w-full sm:w-64"
          >
            {IMPORT_DATE_FORMATS.map((f) => (
              <NativeSelectOption key={f} value={f}>
                {DATE_FORMAT_LABELS[f]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <p id={`${id}-date-hint`} className="text-sm text-muted-foreground">
            How dates such as the hire date are written in your file.
          </p>
        </div>

        <div role="status" aria-live="polite" id={missingId}>
          {missing.length > 0 && (
            <Alert role={undefined} className="border-warning/40 bg-warning/5">
              <TriangleAlertIcon aria-hidden="true" className="text-warning" />
              <AlertDescription className="text-foreground">
                {requiredUnmappedMessage(missing)}
              </AlertDescription>
            </Alert>
          )}
        </div>
        {serverError && (
          <Alert variant="destructive">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertDescription>{serverError}</AlertDescription>
          </Alert>
        )}

        <StepActions>
          <Button variant="outline" size="lg" onClick={onBack}>
            Back
          </Button>
          <Button
            size="lg"
            disabled={missing.length > 0}
            focusableWhenDisabled
            aria-describedby={missing.length > 0 ? missingId : undefined}
            className={missing.length > 0 ? "opacity-50" : undefined}
            onClick={onNext}
          >
            Next: check data
          </Button>
          <CancelLink />
        </StepActions>
      </CardContent>
    </Card>
  );
}
