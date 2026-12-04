import { InfoIcon } from "lucide-react";
import Link from "next/link";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/** W5: MCP is available (env on) but switched off in-app. Static, not live. */
export function McpOffAlert({ hrAdmin }: { hrAdmin: boolean }) {
  return (
    <Alert role={undefined} className="mb-4">
      <InfoIcon aria-hidden="true" />
      <AlertTitle>AI assistant access is turned off</AlertTitle>
      <AlertDescription>
        <p>
          Your organisation has turned off AI assistant access, so tokens
          can&apos;t be created or used right now. Your tokens are kept and work
          again if it&apos;s turned back on, unless they&apos;ve expired.{" "}
          {hrAdmin ? (
            <>
              Turn it on in{" "}
              <Link
                href="/settings/ai-access"
                className="font-medium underline underline-offset-4"
              >
                Settings &gt; AI assistant access
              </Link>
              .
            </>
          ) : (
            "Ask your HR administrator if you need it."
          )}
        </p>
      </AlertDescription>
    </Alert>
  );
}
