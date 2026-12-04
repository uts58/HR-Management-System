"use client";

import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "cn";

import { Button } from "@/components/ui/button";

export const COPY_FAILED_MESSAGE =
  "Couldn't copy. Select the text and copy it yourself.";

/**
 * Icon button that copies `value` with the Clipboard API. After copying, its
 * accessible name becomes "{label} copied" and a polite live region says
 * "Copied"; focus stays on the button. If the API is missing or rejects, the
 * error copy is shown next to it (docs/design/mcp-access-tokens.md §7, §9).
 */
export function CopyButton({
  value,
  label,
  copyLabel,
  onCopied,
  className,
}: {
  value: string;
  /** Noun used in "{label} copied", e.g. "Access token". */
  label: string;
  /** Accessible name before copying; defaults to "Copy {label}". */
  copyLabel?: string;
  onCopied?: () => void;
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={
          state === "copied"
            ? `${label} copied`
            : (copyLabel ?? `Copy ${label.toLowerCase()}`)
        }
        onClick={async () => {
          clearTimeout(timer.current);
          try {
            await navigator.clipboard.writeText(value);
            setState("copied");
            onCopied?.();
            timer.current = setTimeout(() => setState("idle"), 2000);
          } catch {
            setState("failed");
          }
        }}
      >
        {state === "copied" ? <CheckIcon /> : <CopyIcon />}
      </Button>
      <span
        aria-live="polite"
        className={state === "failed" ? "text-xs text-destructive" : "sr-only"}
      >
        {state === "copied"
          ? "Copied"
          : state === "failed"
            ? COPY_FAILED_MESSAGE
            : ""}
      </span>
    </span>
  );
}

/** A selectable one-line value with a copy button. */
export function CopyValue({
  label,
  value,
  copyLabel,
  onCopied,
  describedBy,
}: {
  label: string;
  value: string;
  copyLabel?: string;
  onCopied?: () => void;
  describedBy?: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </dt>
      <dd className="flex flex-wrap items-center gap-2">
        <code
          aria-describedby={describedBy}
          className="min-w-0 flex-1 rounded-md border bg-muted px-2.5 py-1.5 font-mono text-sm break-all select-all"
        >
          {value}
        </code>
        <CopyButton
          value={value}
          label={label}
          copyLabel={copyLabel}
          onCopied={onCopied}
        />
      </dd>
    </div>
  );
}
