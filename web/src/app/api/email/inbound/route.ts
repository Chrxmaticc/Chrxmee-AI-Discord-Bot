import { ok, bad } from "@/lib/api";
import { ingestInbound, verifyWebhook } from "@/lib/email";

export const dynamic = "force-dynamic";

/** Resend Inbound webhook. Point Resend → Webhooks here (event: email.received). */
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyWebhook(raw, req.headers)) return bad("bad signature", 401);
  let payload: any = {};
  try {
    payload = JSON.parse(raw);
  } catch {
    return bad("bad json");
  }
  try {
    await ingestInbound(payload);
    return ok({ ok: true });
  } catch (e: any) {
    return bad(e.message, 500);
  }
}
