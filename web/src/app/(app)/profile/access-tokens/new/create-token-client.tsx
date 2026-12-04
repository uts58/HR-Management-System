"use client";

import { KeyRoundIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import type { ActionResult } from "@/contracts";
import {
  ACCESS_TOKEN_NAME_MAX,
  DEFAULT_ACCESS_TOKEN_EXPIRY_DAYS,
  MAX_ACTIVE_ACCESS_TOKENS,
  type CreatedAccessToken,
  type McpAccessScope,
} from "@/contracts/mcp";
import { claudeCodeCommand } from "@/components/access-tokens/client-config";
import { accessLabel } from "@/components/access-tokens/token-status";
import { CopyValue } from "@/components/common/copy-value";
import { PageHeader, type Crumb } from "@/components/common/page-header";
import {
  ActionForm,
  SubmitButton,
  useFieldErrors,
} from "@/components/forms/action-form";
import {
  SelectField,
  TextField,
  type SelectOption,
} from "@/components/forms/form-field";
import type { FormAction } from "@/components/forms/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  FieldDescription,
  FieldError,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { formatInstant } from "@/components/date-format";
import { createAccessTokenSchema } from "@/lib/validation/access-tokens";
import { createMyAccessToken } from "@/server/actions/mcp";

const LIST_HREF = "/profile/access-tokens";

const BREADCRUMBS: Crumb[] = [
  { label: "Dashboard", href: "/dashboard" },
  { label: "My profile", href: "/profile" },
  { label: "AI assistant access", href: LIST_HREF },
  { label: "Create token" },
];

const CREATE_ERRORS: Partial<Record<string, string>> = {
  FORBIDDEN:
    "AI assistant access was turned off, so this token wasn't created.",
  INTERNAL: "The token couldn't be created. Try again.",
};

const createToken: FormAction<CreatedAccessToken> = async (prev, formData) => {
  const result: ActionResult<CreatedAccessToken> = await createMyAccessToken(
    prev,
    formData,
  );
  if (result.ok) return result;
  const message = CREATE_ERRORS[result.error.code] ?? result.error.message;
  return { ok: false, error: { ...result.error, message } };
};

function AccessField({ hrAdmin }: { hrAdmin: boolean }) {
  const id = useId();
  const [access, setAccess] = useState<McpAccessScope>("read");
  const errors = useFieldErrors("access");
  const options: { value: McpAccessScope; hint: string }[] = [
    {
      value: "read",
      hint: "The assistant can look things up but can't change anything.",
    },
    {
      value: "read_write",
      hint: hrAdmin
        ? "The assistant can also apply for leave for you and approve or reject leave requests."
        : "The assistant can also apply for leave for you.",
    },
  ];
  return (
    <div className="flex flex-col gap-3">
      <FieldSet
        aria-describedby={errors?.length ? `${id}-error` : undefined}
        data-invalid={errors?.length ? true : undefined}
      >
        <FieldLegend variant="label">Access</FieldLegend>
        <div className="flex flex-col gap-3">
          {options.map((o) => (
            <div key={o.value} className="flex items-start gap-2">
              <input
                type="radio"
                id={`${id}-${o.value}`}
                name="access"
                value={o.value}
                checked={access === o.value}
                onChange={() => setAccess(o.value)}
                aria-describedby={`${id}-${o.value}-hint`}
                className="mt-0.5 size-4 accent-primary"
              />
              <div className="flex flex-col gap-0.5">
                <label htmlFor={`${id}-${o.value}`} className="text-sm">
                  {accessLabel(o.value)}
                </label>
                <p
                  id={`${id}-${o.value}-hint`}
                  className="text-sm text-muted-foreground"
                >
                  {o.hint}
                </p>
              </div>
            </div>
          ))}
        </div>
        {errors?.length ? (
          <FieldError id={`${id}-error`}>{errors.join(" ")}</FieldError>
        ) : null}
      </FieldSet>
      {access === "read_write" && (
        <Alert role={undefined} className="border-warning/40 bg-warning/5">
          <TriangleAlertIcon aria-hidden="true" className="text-warning" />
          <AlertDescription>
            The assistant can act without asking you. Text it reads, such as a
            leave reason, could trick it into an action you didn&apos;t intend.
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function PiiField() {
  const id = useId();
  const [pii, setPii] = useState(false);
  const ackErrors = useFieldErrors("piiAcknowledged");
  const ackErrorId = ackErrors?.length ? `${id}-ack-error` : undefined;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          id={`${id}-pii`}
          name="pii"
          checked={pii}
          onChange={(e) => setPii(e.target.checked)}
          aria-describedby={`${id}-pii-hint`}
          className="mt-0.5 size-4 accent-primary"
        />
        <div className="flex flex-col gap-0.5">
          <label htmlFor={`${id}-pii`} className="text-sm font-medium">
            Include personal details
          </label>
          <FieldDescription id={`${id}-pii-hint`}>
            Lets the assistant read date of birth, contact number, gender and
            marital status, and leave reasons, on the records you can already
            see, including your own. Leave this off unless you need it.
          </FieldDescription>
        </div>
      </div>
      {pii && (
        <div className="ml-6 flex flex-col gap-1">
          <div className="flex items-start gap-2">
            <input
              type="checkbox"
              id={`${id}-ack`}
              name="piiAcknowledged"
              required
              aria-required="true"
              aria-invalid={ackErrors?.length ? true : undefined}
              aria-describedby={ackErrorId}
              className="mt-0.5 size-4 accent-primary"
            />
            <label htmlFor={`${id}-ack`} className="text-sm">
              I understand these details will be sent to my assistant&apos;s
              provider.
            </label>
          </div>
          {ackErrors?.length ? (
            <FieldError id={ackErrorId}>
              Confirm that you understand before including personal details.
            </FieldError>
          ) : null}
        </div>
      )}
    </div>
  );
}

function CreateForm({
  hrAdmin,
  atCap,
  expiryOptions,
  onCreated,
}: {
  hrAdmin: boolean;
  atCap: boolean;
  expiryOptions: SelectOption[];
  onCreated: (created: CreatedAccessToken) => void;
}) {
  return (
    <ActionForm
      aria-label="Create access token"
      action={createToken}
      schema={createAccessTokenSchema}
      errorTitle="Couldn't create token"
      onSuccess={onCreated}
    >
      {atCap && (
        <Alert variant="destructive" role={undefined}>
          <TriangleAlertIcon aria-hidden="true" />
          <AlertDescription>
            <p>
              You already have {MAX_ACTIVE_ACCESS_TOKENS} active tokens. Revoke
              one first.{" "}
              <Link
                href={LIST_HREF}
                className="font-medium underline underline-offset-4"
              >
                Go to your tokens
              </Link>
            </p>
          </AlertDescription>
        </Alert>
      )}
      <TextField
        name="name"
        label="Token name"
        required
        maxLength={ACCESS_TOKEN_NAME_MAX}
        autoComplete="off"
        description={
          <>
            So you can recognise it later, e.g. &quot;Work laptop&quot; or
            &quot;Claude Code&quot;.
          </>
        }
      />
      <AccessField hrAdmin={hrAdmin} />
      <SelectField
        name="expiresInDays"
        label="Expires after"
        required
        defaultValue={DEFAULT_ACCESS_TOKEN_EXPIRY_DAYS}
        options={expiryOptions}
      />
      <PiiField />
      <Alert role={undefined} className="border-warning/40 bg-warning/5">
        <TriangleAlertIcon aria-hidden="true" className="text-warning" />
        <AlertTitle>Your data will leave this system</AlertTitle>
        <AlertDescription>
          Anything the assistant reads through this token is sent to the company
          that runs the assistant (for example Anthropic for Claude) and handled
          under their terms, not ours. Only connect assistants your organisation
          allows.
        </AlertDescription>
      </Alert>
      <div className="flex flex-wrap gap-2">
        <SubmitButton pendingLabel="Creating…" disabled={atCap}>
          Create token
        </SubmitButton>
        <ButtonLink variant="outline" size="lg" href={LIST_HREF}>
          Cancel
        </ButtonLink>
      </div>
    </ActionForm>
  );
}

function Reveal({
  created,
  endpoint,
}: {
  created: CreatedAccessToken;
  endpoint: string;
}) {
  const router = useRouter();
  const id = useId();
  const headingRef = useRef<HTMLDivElement>(null);
  const stayRef = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const { token, secret } = created;
  const warningId = `${id}-once`;

  useEffect(() => {
    document.title = "Token created";
    const h1 = headingRef.current?.querySelector<HTMLElement>("h1");
    h1?.setAttribute("tabindex", "-1");
    h1?.focus();
  }, []);

  useEffect(() => {
    if (copied) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [copied]);

  const markCopied = () => setCopied(true);
  const leave = () => {
    router.push(LIST_HREF);
    toast.success("Token created");
  };

  const summary = [
    token.name,
    accessLabel(token.grant.access),
    ...(token.grant.pii ? ["Personal details"] : []),
    `Expires ${formatInstant(new Date(token.expiresAt), { dateOnly: true })}`,
  ].join(" · ");

  return (
    <div className="mx-auto w-full max-w-2xl">
      <div ref={headingRef} className="[&_h1]:outline-none">
        <PageHeader title="Token created" breadcrumbs={BREADCRUMBS} />
      </div>
      <div className="flex flex-col gap-6">
        <section
          aria-label="Copy your token now"
          className="flex flex-col gap-4 rounded-xl border border-warning/40 bg-warning/5 p-4"
        >
          <div className="flex items-start gap-3">
            <KeyRoundIcon
              className="mt-0.5 size-5 shrink-0 text-warning"
              aria-hidden="true"
            />
            <div className="flex flex-col gap-1">
              <h2 className="font-heading font-semibold">
                Copy your token now
              </h2>
              <p id={warningId} className="text-sm text-muted-foreground">
                This token is shown only once. We store only a scrambled copy,
                so we can&apos;t show it again. If you lose it, revoke it and
                create a new one.
              </p>
            </div>
          </div>
          <dl>
            <CopyValue
              label="Access token"
              value={secret}
              copyLabel="Copy access token"
              describedBy={warningId}
              onCopied={markCopied}
            />
          </dl>
          <p className="text-sm text-muted-foreground">{summary}</p>
        </section>

        <Card>
          <CardContent className="flex flex-col gap-4">
            <h2 className="font-heading font-semibold">
              Connect your assistant
            </h2>
            <Tabs defaultValue="generic">
              <TabsList>
                <TabsTab value="generic">Any MCP client</TabsTab>
                <TabsTab value="claude-code">Claude Code</TabsTab>
              </TabsList>
              <TabsPanel value="generic">
                <p className="text-sm text-muted-foreground">
                  Use these in your assistant&apos;s settings for a remote MCP
                  server (Streamable HTTP).
                </p>
                <dl className="flex flex-col gap-3">
                  <CopyValue
                    label="Server URL"
                    value={endpoint}
                    copyLabel="Copy server URL"
                    onCopied={markCopied}
                  />
                  <CopyValue
                    label="Header"
                    value={`Authorization: Bearer ${secret}`}
                    copyLabel="Copy header"
                    onCopied={markCopied}
                  />
                </dl>
                <p className="text-sm text-muted-foreground">
                  Your assistant must support remote MCP servers over HTTP with
                  a custom Authorization header.
                </p>
              </TabsPanel>
              <TabsPanel value="claude-code">
                <p className="text-sm text-muted-foreground">
                  Run this in a terminal:
                </p>
                <dl>
                  <CopyValue
                    label="Terminal command"
                    value={claudeCodeCommand(endpoint, secret)}
                    copyLabel="Copy terminal command"
                    onCopied={markCopied}
                  />
                </dl>
              </TabsPanel>
            </Tabs>
          </CardContent>
        </Card>

        <div>
          <Button
            size="lg"
            onClick={() => (copied ? leave() : setLeaveOpen(true))}
          >
            Done
          </Button>
        </div>
      </div>

      <AlertDialog open={leaveOpen} onOpenChange={setLeaveOpen}>
        <AlertDialogContent
          className="data-[size=default]:sm:max-w-md"
          initialFocus={stayRef}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              Leave without copying the token?
            </AlertDialogTitle>
            <AlertDialogDescription>
              You won&apos;t be able to see it again. You can revoke it and
              create a new one.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              ref={stayRef}
              variant="outline"
              onClick={() => setLeaveOpen(false)}
            >
              Stay and copy
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setLeaveOpen(false);
                leave();
              }}
            >
              Leave anyway
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function CreateTokenClient({
  hrAdmin,
  atCap,
  expiryOptions,
  endpoint,
}: {
  hrAdmin: boolean;
  atCap: boolean;
  expiryOptions: SelectOption[];
  endpoint: string;
}) {
  const [created, setCreated] = useState<CreatedAccessToken | null>(null);

  return (
    <>
      {/* Stays mounted so the reveal is announced (a11y criterion 2). */}
      <p role="status" aria-live="polite" className="sr-only">
        {created ? "Token created. Copy it now; it's shown only once." : ""}
      </p>
      {created ? (
        <Reveal created={created} endpoint={endpoint} />
      ) : (
        <CreateView
          hrAdmin={hrAdmin}
          atCap={atCap}
          expiryOptions={expiryOptions}
          onCreated={setCreated}
        />
      )}
    </>
  );
}

function CreateView({
  hrAdmin,
  atCap,
  expiryOptions,
  onCreated,
}: {
  hrAdmin: boolean;
  atCap: boolean;
  expiryOptions: SelectOption[];
  onCreated: (created: CreatedAccessToken) => void;
}) {
  return (
    <div className="mx-auto w-full max-w-lg">
      <PageHeader title="Create access token" breadcrumbs={BREADCRUMBS} />
      <Card>
        <CardContent>
          <CreateForm
            hrAdmin={hrAdmin}
            atCap={atCap}
            expiryOptions={expiryOptions}
            onCreated={onCreated}
          />
        </CardContent>
      </Card>
    </div>
  );
}
