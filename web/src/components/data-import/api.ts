import type { ActionResult } from "@/contracts/common";
import {
  DATA_ROUTES,
  IMPORT_FORM_FIELDS,
  type CommitImportOptions,
  type CommitImportResult,
  type ImportAnalysis,
  type ImportOptions,
  type ImportReport,
} from "@/contracts/data";

import { networkFailure, readRouteResult } from "./import-state";

// Same-origin fetches to the /api/data import routes (ADR-0012). The browser
// sends our Origin, which the routes require.

async function post<T>(
  url: string,
  file: File,
  options?: ImportOptions | CommitImportOptions,
): Promise<ActionResult<T>> {
  const body = new FormData();
  body.append(IMPORT_FORM_FIELDS.file, file);
  if (options) body.append(IMPORT_FORM_FIELDS.options, JSON.stringify(options));
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      body,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return networkFailure<T>();
  }
  return readRouteResult<T>(response);
}

export const analyzeImport = (file: File) =>
  post<ImportAnalysis>(DATA_ROUTES.analyzeImport, file);

export const dryRunImport = (file: File, options: ImportOptions) =>
  post<ImportReport>(DATA_ROUTES.dryRunImport, file, options);

export const commitImport = (file: File, options: CommitImportOptions) =>
  post<CommitImportResult>(DATA_ROUTES.commitImport, file, options);

/** Saves text as a file through a temporary object URL. */
export function saveText(text: string, fileName: string, type = "text/csv") {
  saveBlob(new Blob([text], { type: `${type};charset=utf-8` }), fileName);
}

export function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
