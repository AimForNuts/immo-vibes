import { auth } from "@/lib/auth";
import { getIdleMmoRateLimitSnapshot } from "@/lib/idlemmo-rate-limit";
import { getUserIdlemmoToken } from "@/lib/services/auth-users.service";

export async function GET(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  const token = await getUserIdlemmoToken(session.user.id);
  if (!token) return Response.json({ error: "No API token" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  try {
    return Response.json(await getIdleMmoRateLimitSnapshot(token), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return Response.json({ error: "Shared API request status is unavailable." }, {
      status: 503, headers: { "Cache-Control": "no-store" },
    });
  }
}
