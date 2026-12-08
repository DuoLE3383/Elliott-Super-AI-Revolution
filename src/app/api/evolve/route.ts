// ─── /api/evolve — vong tu tien hoa chien luoc (0.2.54) ──────────────────────
// GET                    → EvolveInfo: trang thai vong, ban ap in progress theo doi
//                          (tien do n/N trade), 20 quyet dinh gan most.
// POST {action:"run"}    → chay MOT vong ngay (de xuat → backtest → ap if
//                          exceed moc). Giu nguyen moi guardrail (cooldown…).
// POST {action:"watch"}  → quet theo doi ngay (tu hoan tac if te hon moc).
//
// Vong day du: Strategy Lab sinh ung vien tu du lieu in progress tich hop (feature
// importance champion + grid quanh cfg) → LLM de xuat them 1 ung vien outside
// luoi (fail-open) → backtest DUNG thuat toan engine above klines that → ap ke
// win enter settings → theo doi trade giay that → tu hoan tac. Chi tiet:
// src/lib/evolve.ts.

import { NextRequest, NextResponse } from "next/server";
import { getEvolveInfo, runEvolveRoundNow, runEvolveWatchNow, setEvolveEvent } from "@/lib/engine";
import { tgSendMessage } from "@/lib/telegram-store";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(await getEvolveInfo(), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json(
      { error: "evolve_info_failed", detail: e instanceof Error ? e.message : "unknown" },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  try {
    if (body.action === "run") return NextResponse.json(await runEvolveRoundNow());
    if (body.action === "watch") return NextResponse.json(await runEvolveWatchNow());
    if (body.action === "set") {
      return NextResponse.json(
        await setEvolveEvent({ at: body.at as string | undefined, combo: body.combo as string | undefined, decision: body.decision as string | undefined }),
      );
    }
    if (body.action === "notify") {
      const info: any = await getEvolveInfo();
      const a = info.active;
      const msg = [
        `🧬 <b>SELF-EVOLUTION</b>`,
        `🤖 Agent HERCULES · Book B (XGB)`,
        ``,
        `🧪 Active combo: <b>${a?.combo ?? "—"}</b>${a?.name ? " — " + a.name : ""}`,
        `👀 Watch: ${info.watch?.n ?? 0}/${info.watch?.need ?? 15} trades · Cooldown: ${info.cooldownH ?? 24}h`,
        ``,
        `📊 Status: ${a ? "promoted at " + a.at : "no active combo"}`,
      ].join("\n");
      const r = await tgSendMessage(msg, "HTML");
      return NextResponse.json({ sent: r.ok ? ["evolve-notify"] : [] });
    }
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  } catch (e) {
    return NextResponse.json(
      { error: "evolve_run_failed", detail: e instanceof Error ? e.message : "unknown" },
      { status: 500 },
    );
  }
}
