import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { getIdleMmoApiKeyId } from "@/lib/idlemmo-rate-limit";
import { getUserIdlemmoToken } from "@/lib/services/auth-users.service";
import { DashboardShell } from "@/components/dashboard-shell";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth.api.getSession({ headers: await headers() });
  const token = session ? await getUserIdlemmoToken(session.user.id) : null;
  const idlemmoKeyId = token ? await getIdleMmoApiKeyId(token) : null;

  return <DashboardShell idlemmoKeyId={idlemmoKeyId}>{children}</DashboardShell>;
}
