import { BotIcon, KeyRoundIcon } from "lucide-react";
import type { Metadata } from "next";

import { requireSession } from "@/auth";
import { NotFoundState } from "@/components/common/not-found-state";
import { PageHeader } from "@/components/common/page-header";
import { EmployeeDetails } from "@/components/employees/employee-details";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { toActor } from "@/server/action";
import { employeeService } from "@/server/employee/service";
import { isServiceError } from "@/server/errors";
import { isMcpEnvEnabled } from "@/env";

export const metadata: Metadata = { title: "My profile" };

export default async function ProfilePage() {
  const session = await requireSession({ onFail: "redirect" });
  const profile = await employeeService
    .getMyProfile(toActor(session))
    .catch((e: unknown) => {
      if (isServiceError(e) && e.code === "NOT_FOUND") return null;
      throw e;
    });

  if (!profile) {
    return (
      <NotFoundState
        title="No employee record"
        description="Your account isn't linked to an employee record. Contact HR if this is unexpected."
      />
    );
  }

  return (
    <>
      <PageHeader
        title="My profile"
        description="Contact HR to correct any of these details."
        breadcrumbs={[
          { label: "Dashboard", href: "/dashboard" },
          { label: "My profile" },
        ]}
        actions={
          <>
            <ButtonLink variant="outline" href="/change-password">
              <KeyRoundIcon aria-hidden="true" />
              Change password
            </ButtonLink>
            {isMcpEnvEnabled() && (
              <ButtonLink variant="outline" href="/profile/access-tokens">
                <BotIcon aria-hidden="true" />
                AI assistant access
              </ButtonLink>
            )}
          </>
        }
      />
      <Card>
        <CardContent>
          <EmployeeDetails employee={profile} />
        </CardContent>
      </Card>
    </>
  );
}
