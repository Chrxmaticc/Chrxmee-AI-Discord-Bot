import { ok, bad } from "@/lib/api";
import { checkCron } from "@/lib/auth";
import { runDueScheduled, runQueuedTasks } from "@/lib/team";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request) {
  if (!process.env.CRON_SECRET) return bad("CRON_SECRET is not set", 500);
  if (!checkCron(req)) return bad("unauthorized", 401);
  try {
    const tasks = await runQueuedTasks();
    const scheduled = await runDueScheduled();
    return ok({ ok: true, tasks, scheduled });
  } catch (e: any) {
    return bad(e.message || "cron failed", 500);
  }
}
