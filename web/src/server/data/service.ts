import "server-only";

import { Role, type AccountAdminApi } from "@/contracts/auth";
import type { DataService } from "@/contracts/data";
import {
  commitImportOptionsSchema,
  exportQuerySchema,
  importOptionsSchema,
} from "@/lib/validation/data";
import { accountAdmin as defaultAccountAdmin } from "../account-admin-seam";
import { recordDatasetEvent } from "../audit/record";
import { db } from "../db";
import { assertRole } from "../shared";
import { buildExport, templateFile } from "./export";
import { commit, dryRun } from "./import";
import { analyzeFile, loadImportFile } from "./import-rows";

// CSV import and full data export, HR_ADMIN only (issue #32, ADR-0012).

export function createDataService(
  accounts: Pick<AccountAdminApi, "updateDisplayName"> = defaultAccountAdmin,
): DataService {
  return {
    async analyzeImport(actor, file) {
      assertRole(actor, Role.HR_ADMIN);
      return analyzeFile(loadImportFile(file.bytes));
    },

    async dryRunImport(actor, file, rawOptions) {
      assertRole(actor, Role.HR_ADMIN);
      const options = importOptionsSchema.parse(rawOptions ?? {});
      return dryRun({ file: loadImportFile(file.bytes), options });
    },

    async commitImport(actor, file, rawOptions) {
      assertRole(actor, Role.HR_ADMIN);
      const { expectedFingerprint, ...options } =
        commitImportOptionsSchema.parse(rawOptions ?? {});
      return commit(
        actor,
        { file: loadImportFile(file.bytes), options },
        expectedFingerprint,
        accounts,
      );
    },

    async exportData(actor, rawQuery) {
      assertRole(actor, Role.HR_ADMIN);
      const query = exportQuerySchema.parse(rawQuery ?? {});
      const { file, counts } = await buildExport(query);
      // The entry is written before the file is handed over, so every
      // download is on record. No leave reasons or other row values.
      await recordDatasetEvent(db, {
        actor,
        action: "EXPORT",
        dataset: query.entity,
        details: {
          format: query.format,
          includeTerminated: query.includeTerminated,
          counts,
        },
      });
      return file;
    },

    async importTemplate(actor) {
      assertRole(actor, Role.HR_ADMIN);
      return templateFile();
    },
  };
}

export const dataService: DataService = createDataService();
