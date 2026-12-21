import { ok, bad, guard, body } from "@/lib/api";
import { list, update, get, insert } from "@/lib/store";
import { approveEmail } from "@/lib/tools";

export const dynamic = "force-dynamic";

export async function GET() {
  const g = await guard();
  if (g) return g;
  const all = await list("approvals", 50);
  return ok({ approvals: all.filter((a) => a.status === "pending").slice(0, 20) });
}

export async function POST(req: Request) {
  const g = await guard();
  if (g) return g;
  const { id, action } = await body<{ id?: string; action?: "approve" | "deny" }>(req);
  if (!id) return bad("missing id");
  const a = await get("approvals", id);
  if (!a || a.status !== "pending") return bad("nothing pending with that id", 404);
  if (action === "deny") {
    const r = await update("approvals", id, { status: "denied" });
    return ok({ approval: r });
  }
  if (a.kind === "email") {
    const r = await approveEmail(id);
    await insert("activity", { bot: a.bot, kind: "email", text: r?.status === "sent" ? `sent email to ${a.payload.to}` : `email to ${a.payload.to} failed: ${r?.error || "unknown"}`, meta: r?.result || {} });
    return ok({ approval: r });
  }
  return bad("unknown approval kind");
}
