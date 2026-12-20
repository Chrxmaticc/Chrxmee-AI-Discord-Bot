import { ok, guard } from "@/lib/api";
import { recentEmail } from "@/lib/email";

export const dynamic = "force-dynamic";

export async function GET() {
  const g = await guard();
  if (g) return g;
  return ok({ emails: await recentEmail(20) });
}
