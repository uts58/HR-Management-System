import "server-only";

import { unstable_rethrow } from "next/navigation";
import { Role } from "@/contracts/auth";
import type { ActionResult, Actor, ErrorCode } from "@/contracts/common";
import {
  IMPORT_FORM_FIELDS,
  IMPORT_MAX_BYTES,
  type DataService,
  type DownloadFile,
  type ImportFileInput,
} from "@/contracts/data";
import { env } from "@/env";
import { toActor } from "../action";
import type { AuthGate } from "../auth-seam";
import * as authSeam from "../auth-seam";
import {
  forbiddenError,
  toActionResult,
  validationError,
  type ErrorLogger,
} from "../errors";
import { revalidateApp } from "../revalidate";
import { FILE_MESSAGES } from "./import-rows";
import { dataService } from "./service";

// Route handlers for /api/data/* (ADR-0012 §3). The import upload goes
// through these, not a server action, so only these routes accept 5 MB;
// serverActions.bodySizeLimit stays at Next's default for everything else.

/** File cap plus room for the multipart framing and the options JSON. */
export const IMPORT_MAX_REQUEST_BYTES = IMPORT_MAX_BYTES + 64 * 1024;

const STATUS: Record<ErrorCode, number> = {
  VALIDATION: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INTERNAL: 500,
};

const NO_STORE = { "Cache-Control": "no-store" } as const;

export const CROSS_ORIGIN_MESSAGE = "This request came from another site.";

class TooLargeError extends Error {}

function json<T>(result: ActionResult<T>, status?: number): Response {
  return Response.json(result, {
    status: status ?? (result.ok ? 200 : STATUS[result.error.code]),
    headers: NO_STORE,
  });
}

function errorResponse(e: unknown, log?: ErrorLogger): Response {
  unstable_rethrow(e);
  if (e instanceof TooLargeError) {
    return json(
      toActionResult(validationError({ file: [FILE_MESSAGES.tooBig] })),
      413,
    );
  }
  return json(toActionResult(e, log));
}

/** Reads at most `max` bytes of the body; more throws TooLargeError. */
async function readCapped(request: Request, max: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) throw new TooLargeError();
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new TooLargeError();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function readImportForm(
  request: Request,
): Promise<{ file: ImportFileInput; options: unknown }> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    throw validationError({ file: [FILE_MESSAGES.noFile] });
  }
  const body = await readCapped(request, IMPORT_MAX_REQUEST_BYTES);
  let form: FormData;
  try {
    form = await new Response(body as BodyInit, {
      headers: { "content-type": contentType },
    }).formData();
  } catch {
    throw validationError({ file: [FILE_MESSAGES.noFile] });
  }
  const file = form.get(IMPORT_FORM_FIELDS.file);
  if (!(file instanceof Blob)) {
    throw validationError({ file: [FILE_MESSAGES.noFile] });
  }
  if (file.size > IMPORT_MAX_BYTES) throw new TooLargeError();
  const rawOptions = form.get(IMPORT_FORM_FIELDS.options);
  let options: unknown = {};
  if (typeof rawOptions === "string" && rawOptions.trim() !== "") {
    try {
      options = JSON.parse(rawOptions);
    } catch {
      throw validationError({ options: ["Options must be JSON."] });
    }
  }
  return { file: { bytes: new Uint8Array(await file.arrayBuffer()) }, options };
}

function download(file: DownloadFile): Response {
  return new Response(file.body as BodyInit, {
    status: 200,
    headers: {
      ...NO_STORE,
      "Content-Type": file.contentType,
      "Content-Disposition": `attachment; filename="${file.fileName}"`,
      "Content-Length": String(file.body.byteLength),
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export interface DataHttpDeps {
  auth: Pick<AuthGate, "requireRole">;
  service: DataService;
  /** Our own origin; a cookie-authenticated POST must come from it. */
  allowedOrigin: () => string | null;
  revalidate: () => void;
  log?: ErrorLogger;
}

export function createDataRouteHandlers(deps: DataHttpDeps) {
  async function hrActor(): Promise<Actor> {
    const session = await deps.auth.requireRole(Role.HR_ADMIN, {
      onFail: "throw",
    });
    return toActor(session);
  }

  /** Server actions get this check from Next; route handlers need their own. */
  function assertSameOrigin(request: Request): void {
    const expected = deps.allowedOrigin() ?? new URL(request.url).origin;
    if (request.headers.get("origin") !== expected) {
      throw forbiddenError(CROSS_ORIGIN_MESSAGE);
    }
  }

  function importRoute<T>(
    run: (actor: Actor, file: ImportFileInput, options: unknown) => Promise<T>,
    after?: (result: T) => void,
  ) {
    return async function POST(request: Request): Promise<Response> {
      try {
        const actor = await hrActor();
        assertSameOrigin(request);
        const { file, options } = await readImportForm(request);
        const data = await run(actor, file, options);
        after?.(data);
        return json({ ok: true, data });
      } catch (e) {
        return errorResponse(e, deps.log);
      }
    };
  }

  const analyzeImport = importRoute((actor, file) =>
    deps.service.analyzeImport(actor, file),
  );

  const dryRunImport = importRoute((actor, file, options) =>
    deps.service.dryRunImport(actor, file, options as never),
  );

  const commitImport = importRoute(
    (actor, file, options) =>
      deps.service.commitImport(actor, file, options as never),
    (result) => {
      if (result.status === "committed") deps.revalidate();
    },
  );

  async function exportData(request: Request): Promise<Response> {
    try {
      const actor = await hrActor();
      // A cross-site link must not make a signed-in admin's browser export.
      if (request.headers.get("sec-fetch-site") === "cross-site") {
        throw forbiddenError(CROSS_ORIGIN_MESSAGE);
      }
      const params = new URL(request.url).searchParams;
      const query = Object.fromEntries(
        ["format", "entity", "includeTerminated"].flatMap((k) => {
          const v = params.get(k);
          return v === null ? [] : [[k, v]];
        }),
      );
      return download(await deps.service.exportData(actor, query as never));
    } catch (e) {
      return errorResponse(e, deps.log);
    }
  }

  async function template(): Promise<Response> {
    try {
      return download(await deps.service.importTemplate(await hrActor()));
    } catch (e) {
      return errorResponse(e, deps.log);
    }
  }

  return { analyzeImport, dryRunImport, commitImport, exportData, template };
}

function ownOrigin(): string | null {
  try {
    return env.BETTER_AUTH_URL ? new URL(env.BETTER_AUTH_URL).origin : null;
  } catch {
    return null;
  }
}

export const dataRoutes = createDataRouteHandlers({
  auth: { requireRole: (...args) => authSeam.requireRole(...args) },
  service: dataService,
  allowedOrigin: ownOrigin,
  revalidate: revalidateApp,
});
