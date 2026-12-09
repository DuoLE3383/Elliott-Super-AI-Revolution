export const runtime = "nodejs";
// ─── /api/tune2 — "NANG CAP CAP 2": de xuat RR + Quality floor cho 3 book ──────
// GET              → de xuat DA LUU (db/tune2-proposal.json; lan dau tu compute tu
//                    so that of ca ba book) + gia tri in progress hieu luc of cac num.
//                    File has san then KHONG dung DB — GET luon nhe, not dot DB
//                    (bai hoc vu integrity_check: poll not is quet DB).
// POST refresh     → do lai tu DB + sinh lai de xuat (giu trang thai applied/
//                    dismissed of same param), luu file.
// POST apply {book}→ AP cac de xuat pending of MOT book: setOverride cho num
//                    runtime (RR_TP_RATIO, VUL_*, WYC_*), syncEngine cho floor
//                    book B (minScore/minAuc/minAcc); danh dau applied in file.
// POST dismiss {book} → skip cac de xuat pending of book that (giu file to xem lai).

import { NextResponse } from "next/server";
import {
  computeTune2File,
  ensureTune2File,
  loadTune2File,
  saveTune2File,
  tune2CurrentWithEngine,
  type BookId,
  type Tune2Item,
} from "@/lib/tune2";
import { setOverride } from "@/lib/params-store";
import { syncEngine } from "@/lib/engine";

export const dynamic = "force-dynamic";

const asBook = (v: unknown): BookId | null => (v === "a" || v === "b" || v === "c" ? v : null);

/** Ap MOT item. Tra ve cfg patch book B (if has) to client dong bo localStorage. */
function applyItem(item: Tune2Item): Record<string, number> {
  // floor book B — live in cfg engine, KHONG must param override
  if (item.book === "b" && item.kind === "floor") {
    const cfg: Record<string, number> = {};
    if (item.param === "minScore" && item.to !== item.from) cfg.minScore = item.to;
    for (const e of item.extras) {
      if (e.to !== e.from) cfg[e.param] = e.to;
    }
    if (Object.keys(cfg).length > 0) syncEngine({ cfg });
    return cfg;
  }
  // moi num con lai is param runtime (pval) — setOverride validates qua EDITABLE
  if (item.to !== item.from) setOverride(item.param, item.to);
  for (const e of item.extras) {
    if (e.to !== e.from) setOverride(e.param, e.to);
  }
  return {};
}

export async function GET() {
  try {
    const file = await ensureTune2File();
    return NextResponse.json(
      { ok: true, ...file, current: tune2CurrentWithEngine() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "tune2 failed" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid json" }, { status: 400 });
  }

  try {
    if (body.action === "refresh") {
      const prev = loadTune2File();
      const next = await computeTune2File();
      // giu trang thai applied/dismissed of CUNG (book, kind, param) — de xuat
      // old user already ap/already skip not bat lai thanh pending vo explan
      if (prev) {
        const old = new Map(prev.items.filter((i) => i.status !== "pending").map((i) => [`${i.book}:${i.kind}:${i.param}`, i] as const));
        for (const item of next.items) {
          const o = old.get(`${item.book}:${item.kind}:${item.param}`);
          if (o) {
            item.status = o.status;
            item.appliedAt = o.appliedAt;
          }
        }
      }
      saveTune2File(next);
      return NextResponse.json({ ok: true, ...next, current: tune2CurrentWithEngine() });
    }

    if (body.action === "apply" || body.action === "dismiss") {
      const book = asBook(body.book);
      if (!book) return NextResponse.json({ ok: false, error: "book must be a|b|c" }, { status: 400 });
      const file = await ensureTune2File();
      const targets = file.items.filter((i) => i.book === book && i.status === "pending");
      if (targets.length === 0) {
        return NextResponse.json({ ok: true, applied: 0, note: "no pending items", ...file, current: tune2CurrentWithEngine() });
      }
      let cfgPatch: Record<string, number> = {};
      for (const item of targets) {
        if (body.action === "apply") {
          const patch = applyItem(item);
          cfgPatch = { ...cfgPatch, ...patch };
          item.status = "applied";
          item.appliedAt = new Date().toISOString();
        } else {
          item.status = "dismissed";
        }
      }
      saveTune2File(file);
      const note =
        body.action === "apply"
          ? `Applied ${targets.length} ${book.toUpperCase()} book recommendation(s).`
          : `Dismissed ${targets.length} ${book.toUpperCase()} book recommendation(s).`;
      return NextResponse.json({ ok: true, applied: targets.length, cfgPatch, note, ...file, current: tune2CurrentWithEngine() });
    }

    return NextResponse.json({ ok: false, error: "unknown action" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "tune2 post failed" }, { status: 500 });
  }
}
