import { ScrollTextIcon } from "lucide-react";
import type { Metadata } from "next";

import { Role, requireRole } from "@/auth";
import {
  AUDIT_ACTIONS,
  AUDIT_ACTION_LABELS,
  AUDIT_LIST_LIMIT,
  AUDIT_SOURCE_LABELS,
  AUDIT_SYSTEM_ACTOR,
  AUDIT_TARGET_TYPES,
  AUDIT_TARGET_TYPE_LABELS,
  type AuditEntry,
  type AuditValue,
} from "@/contracts";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { LocalTime } from "@/components/local-time";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { auditFilterSchema } from "@/lib/validation";
import { toActor } from "@/server/action";
import { auditService } from "@/server/audit/service";

export const metadata: Metadata = { title: "Audit log" };

function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

function formatValue(v: AuditValue): string {
  if (v === null || v === "") return "—";
  return String(v);
}

function ActorName({ entry }: { entry: AuditEntry }) {
  if (!entry.actor)
    return <span className="text-muted-foreground">System</span>;
  return (
    <div className="flex flex-col">
      <span className="font-medium">{entry.actor.name}</span>
      <span className="text-xs text-muted-foreground">
        {entry.actor.username}
      </span>
    </div>
  );
}

function Changes({ entry }: { entry: AuditEntry }) {
  if (entry.changes.length === 0) {
    return <span className="text-muted-foreground">No field values</span>;
  }
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
      {entry.changes.map((c) => (
        <div key={c.field} className="contents">
          <dt className="font-mono text-muted-foreground">{c.field}</dt>
          <dd className="break-all whitespace-normal">
            <span className="sr-only">before: </span>
            <span className="text-muted-foreground line-through decoration-muted-foreground/50">
              {formatValue(c.before)}
            </span>
            <span aria-hidden="true"> → </span>
            <span className="sr-only">, after: </span>
            <span>{formatValue(c.after)}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default async function AuditLogPage({
  searchParams,
}: PageProps<"/audit">) {
  const session = await requireRole(Role.HR_ADMIN, { onFail: "redirect" });
  const actor = toActor(session);
  const params = await searchParams;
  const raw = {
    actor: one(params.actor),
    action: one(params.action),
    targetType: one(params.targetType),
    targetId: one(params.targetId),
    from: one(params.from),
    to: one(params.to),
  };
  const parsed = auditFilterSchema.safeParse(raw);
  const [entries, actors] = await Promise.all([
    parsed.success
      ? auditService.listAuditEntries(actor, parsed.data)
      : Promise.resolve([]),
    auditService.listAuditActorOptions(actor),
  ]);
  const filterErrors = parsed.success
    ? []
    : [...new Set(parsed.error.issues.map((i) => i.message))];
  const filtered = Object.values(raw).some((v) => v);

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Who changed employees and accounts, and who requested and decided leave, newest first. Entries can't be edited or deleted."
        breadcrumbs={[
          { label: "Dashboard", href: "/dashboard" },
          { label: "Audit log" },
        ]}
      />

      <form
        method="get"
        role="search"
        aria-label="Filter audit entries"
        className="mb-4 flex flex-wrap items-end gap-3"
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="audit-actor">Actor</Label>
          <NativeSelect
            id="audit-actor"
            name="actor"
            defaultValue={raw.actor ?? ""}
          >
            <NativeSelectOption value="">Anyone</NativeSelectOption>
            <NativeSelectOption value={AUDIT_SYSTEM_ACTOR}>
              System
            </NativeSelectOption>
            {actors.map((a) => (
              <NativeSelectOption key={a.userId} value={a.userId}>
                {a.name} ({a.username})
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="audit-action">Action</Label>
          <NativeSelect
            id="audit-action"
            name="action"
            defaultValue={raw.action ?? ""}
          >
            <NativeSelectOption value="">Any action</NativeSelectOption>
            {AUDIT_ACTIONS.map((a) => (
              <NativeSelectOption key={a} value={a}>
                {AUDIT_ACTION_LABELS[a]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="audit-target-type">Target</Label>
          <NativeSelect
            id="audit-target-type"
            name="targetType"
            defaultValue={raw.targetType ?? ""}
          >
            <NativeSelectOption value="">Any target</NativeSelectOption>
            {AUDIT_TARGET_TYPES.map((t) => (
              <NativeSelectOption key={t} value={t}>
                {AUDIT_TARGET_TYPE_LABELS[t]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="audit-target-id">Target ID</Label>
          <Input
            id="audit-target-id"
            name="targetId"
            defaultValue={raw.targetId ?? ""}
            className="w-36"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="audit-from">From (UTC)</Label>
          <Input
            id="audit-from"
            name="from"
            type="date"
            defaultValue={raw.from ?? ""}
            className="w-40"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="audit-to">To (UTC)</Label>
          <Input
            id="audit-to"
            name="to"
            type="date"
            defaultValue={raw.to ?? ""}
            className="w-40"
          />
        </div>
        <div className="flex gap-2">
          <Button type="submit">Filter</Button>
          {filtered && (
            <ButtonLink variant="outline" href="/audit">
              Clear
            </ButtonLink>
          )}
        </div>
      </form>

      {filterErrors.length > 0 && (
        <Alert variant="destructive" className="mb-4">
          <AlertTitle>Check the filters</AlertTitle>
          <AlertDescription>{filterErrors.join(" ")}</AlertDescription>
        </Alert>
      )}

      {entries.length === 0 ? (
        <EmptyState
          icon={ScrollTextIcon}
          title="No audit entries to show"
          description={
            filtered
              ? "Nothing matches these filters."
              : "Changes to employees and accounts, leave requests and leave decisions will appear here."
          }
        />
      ) : (
        <>
          {entries.length === AUDIT_LIST_LIMIT && (
            <p className="mb-2 text-sm text-muted-foreground">
              Showing the newest {AUDIT_LIST_LIMIT} matching entries. Narrow the
              filters to see older ones.
            </p>
          )}
          <Card className="py-0">
            <Table>
              <caption className="sr-only">
                Audit entries, newest first, {entries.length} rows
              </caption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col" className="pl-4">
                    When
                  </TableHead>
                  <TableHead scope="col">Actor</TableHead>
                  <TableHead scope="col">Action</TableHead>
                  <TableHead scope="col">Target</TableHead>
                  <TableHead scope="col" className="pr-4">
                    Changes
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((e) => (
                  <TableRow key={e.id} className="align-top">
                    <TableCell className="pl-4 text-muted-foreground">
                      <LocalTime value={e.createdAt} />
                    </TableCell>
                    <TableCell>
                      <ActorName entry={e} />
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col">
                        <span>{AUDIT_ACTION_LABELS[e.action] ?? e.action}</span>
                        {e.source !== "WEB" && (
                          <span className="text-xs text-muted-foreground">
                            via {AUDIT_SOURCE_LABELS[e.source] ?? e.source}
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="font-medium">
                          {e.target.label ?? "—"}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {AUDIT_TARGET_TYPE_LABELS[e.target.type]} ·{" "}
                          <span className="font-mono">{e.target.id}</span>
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="max-w-md pr-4">
                      <Changes entry={e} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </>
      )}
    </>
  );
}
