"use client";

import { KeyRoundIcon } from "lucide-react";

import type { IssuedCredentials } from "@/contracts";

import { CopyValue } from "./copy-value";

export function CredentialsPanel({
  credentials,
  heading = "Temporary login",
}: {
  credentials: IssuedCredentials;
  heading?: string;
}) {
  return (
    <section
      aria-label={heading}
      className="flex flex-col gap-4 rounded-xl border border-warning/40 bg-warning/5 p-4"
    >
      <div className="flex items-start gap-3">
        <KeyRoundIcon
          className="mt-0.5 size-5 shrink-0 text-warning"
          aria-hidden="true"
        />
        <div className="flex flex-col gap-1">
          <h2 className="font-heading font-semibold">{heading}</h2>
          <p className="text-sm text-muted-foreground">
            This password is shown <strong>only once</strong>. Give it to the
            employee securely; they must choose a new password when they first
            sign in.
          </p>
        </div>
      </div>
      <dl className="flex flex-col gap-3">
        <CopyValue label="Username" value={credentials.username} />
        <CopyValue
          label="Temporary password"
          value={credentials.temporaryPassword}
        />
      </dl>
    </section>
  );
}
