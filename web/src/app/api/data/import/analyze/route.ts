// ADR-0012: HR-only data import/export. Logic lives in server/data.
import { dataRoutes } from "@/server/data/http";

export const POST = dataRoutes.analyzeImport;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
