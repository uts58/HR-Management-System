import { getSession } from "@/auth";
import { signOut } from "@/auth/actions";
import { AppShell } from "@/components/shell/app-shell";
import { isMcpEnvEnabled } from "@/env";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const session = await getSession();
  if (!session) return <>{children}</>;

  return (
    <AppShell
      user={session.user}
      restricted={session.user.mustChangePassword}
      features={{ mcp: isMcpEnvEnabled() }}
      signOutAction={signOut}
    >
      {children}
    </AppShell>
  );
}
