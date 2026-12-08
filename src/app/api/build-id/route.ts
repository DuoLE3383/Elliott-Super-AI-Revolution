export const runtime = 'nodejs';
import { NextResponse } from "next/server";
import { readFileSync } from "fs";
import path from "path";

export const dynamic = "force-dynamic";

/**
 * GET /api/build-id — id of ban build in progress chay above server (runtime).
 * Tab trinh duyet so id this voi <meta name="elliott-build"> is nuong enter
 * HTML luc build; different id → tab tu reload (src/components/build-reload.tsx).
 * Doc public/build-id.txt — file is prebuild write lai cho MOI lan build should
 * noi dung luon khop voi ban bundle above dia (cwd chay standalone is thu muc
 * chua server.js or root project — thu ca hai vi tri).
 */
function readBuildId(): string {
  for (const p of [
    path.join(process.cwd(), "public", "build-id.txt"),
    path.join(process.cwd(), "..", "public", "build-id.txt"),
  ]) {
    try {
      const v = readFileSync(p, "utf8").trim();
      if (v) return v;
    } catch {
      // thu vi tri ke tiep
    }
  }
  return "unknown";
}

export async function GET() {
  return NextResponse.json({ id: readBuildId() }, { headers: { "Cache-Control": "no-store" } });
}
