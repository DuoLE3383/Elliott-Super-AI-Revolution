export const runtime = "nodejs";
// ─── /api/params — read + dat override tham so runtime (server-only) ──────────
// GET  → catalog cac nhom tham so (gia tri hieu luc + override + meta cho UI)
// POST { key, value } → dat override; { key, value: null } → tra ve mac dinh.
// Moi thay change deu hydrateParams() ngay should engine has hieu luc tu tick ke tiep.

import { NextResponse } from "next/server";
import { getOverrides, paramCatalog, setOverride } from "@/lib/params-store";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { groups, file } = paramCatalog();
    return NextResponse.json({ ok: true, groups, file });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "catalog failed" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as { key?: unknown; value?: unknown } | null;
    const key = typeof body?.key === "string" ? body.key : null;
    if (!key) return NextResponse.json({ ok: false, error: "Missing key" }, { status: 400 });
    // value: null = reset ve mac dinh; con lai number | boolean | string
    // (string do setOverride tu validate pattern/maxLen — route only dua qua).
    const raw = body?.value;
    const value =
      raw === null || raw === undefined
        ? null
        : typeof raw === "boolean"
          ? raw
          : typeof raw === "number" && Number.isFinite(raw)
            ? raw
            : typeof raw === "string"
              ? raw
              : null;
    if (raw != null && value === null) {
      return NextResponse.json({ ok: false, error: "Value must be a number, a boolean, a string or null" }, { status: 400 });
    }
    const r = setOverride(key, value);
    if (!r.ok) return NextResponse.json({ ok: false, error: r.error }, { status: 400 });
    const { groups, file } = paramCatalog();
    return NextResponse.json({ ok: true, overrides: getOverrides(), groups, file });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "set failed" }, { status: 500 });
  }
}
