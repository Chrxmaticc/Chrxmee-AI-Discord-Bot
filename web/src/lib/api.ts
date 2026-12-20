// Small helpers for route handlers.

import { NextResponse } from "next/server";
import { isAuthed } from "./auth";

export function ok(data: any, init?: number) {
  return NextResponse.json(data, { status: init || 200 });
}
export function bad(msg: string, status = 400) {
  return NextResponse.json({ error: msg }, { status });
}

/** Guard for app routes. Returns a response when the caller is not allowed. */
export async function guard(): Promise<NextResponse | null> {
  if (!(await isAuthed())) return bad("locked — enter the beta password", 401);
  return null;
}

export async function body<T = any>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}
