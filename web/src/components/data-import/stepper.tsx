import { CheckIcon } from "lucide-react";
import { cn } from "cn";

import { IMPORT_STEPS, type ImportStepNumber } from "./import-state";

/**
 * Step list for the import wizard (spec §8 criterion 2). Below `sm` only the
 * "Step N of 5" text in the page shows (spec §7, mobile).
 */
export function Stepper({ current }: { current: ImportStepNumber }) {
  return (
    <ol
      aria-label="Import steps"
      className="mb-6 hidden flex-wrap gap-x-4 gap-y-2 text-sm sm:flex"
    >
      {IMPORT_STEPS.map((label, index) => {
        const step = index + 1;
        const state =
          step < current ? "done" : step === current ? "current" : "upcoming";
        return (
          <li
            key={label}
            aria-current={state === "current" ? "step" : undefined}
            className={cn(
              "flex items-center gap-2",
              state === "upcoming" && "text-muted-foreground",
              state === "current" && "font-medium text-foreground",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "flex size-6 items-center justify-center rounded-full border text-xs tabular-nums",
                state === "current" &&
                  "border-primary bg-primary text-primary-foreground",
                state === "done" && "border-primary text-primary",
              )}
            >
              {state === "done" ? <CheckIcon className="size-3.5" /> : step}
            </span>
            <span>
              {label}
              <span className="sr-only">
                {state === "done"
                  ? " (completed)"
                  : state === "current"
                    ? " (current step)"
                    : " (not started)"}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
