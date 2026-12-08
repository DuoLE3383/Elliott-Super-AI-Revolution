import { NextRequest, NextResponse } from "next/server";
import { subscribePrices } from "@/lib/price-hub";
import { LIVE_HEARTBEAT_MS, LIVE_MAX_AGE_MS } from "@/lib/params";

/**
 * GET /api/price-stream?symbols=BTCUSDT,ETHUSDT,… — GIÁ TỪNG GIÂY (SSE).
 *
 * Một kết nối WS Bybit duy nhất trên server (src/lib/price-hub.ts) bám
 * tickers.{sym} của mọi symbol có người nghe, flush mỗi giây map
 * { [SYMBOL]: lastPrice }. Client (auto/page, page) merge vào state `tickers`
 * để bảng vị thế / ticker strip / watchlist nhảy từng giây như chart chính.
 *
 * Node cũ không có WebSocket global → hub tự rơi về REST poll (1 request
 * board 24h cho cả sàn, 2.5s/lần) — luồng vẫn chạy, chỉ chậm hơn.
 * Giống /api/stream: server đóng sau LIVE_MAX_AGE_MS, browser tự reconnect.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_SYMBOLS = 60;

export async function GET(req: NextRequest) {
  const raw = (req.nextUrl.searchParams.get("symbols") ?? "").toUpperCase();
  const symbols = [
    ...new Set(
      raw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => /^[A-Z0-9]{5,20}$/.test(s)),
    ),
  ].slice(0, MAX_SYMBOLS);

  if (!symbols.length) {
    return NextResponse.json({ error: "no valid symbols" }, { status: 400 });
  }

  const encoder = new TextEncoder();
  let teardown: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true; // client đã ngắt — teardown sẽ dọn
        }
      };

      write("retry: 3000\n\n");
      write(`event: hello\ndata: ${JSON.stringify({ symbols })}\n\n`);

      const stopHub = subscribePrices(symbols, (prices) => {
        if (!closed && Object.keys(prices).length) {
          write(`event: price\ndata: ${JSON.stringify({ prices, ts: Date.now() })}\n\n`);
        }
      });
      const hb = setInterval(() => write(`: hb ${Date.now()}\n\n`), LIVE_HEARTBEAT_MS);

      const kill = () => {
        if (closed) return;
        closed = true;
        clearInterval(hb);
        stopHub();
        try {
          controller.close();
        } catch {
          // đã close rồi
        }
      };
      teardown = kill;
      req.signal.addEventListener("abort", kill);
      const maxAge = setTimeout(kill, LIVE_MAX_AGE_MS);
      if (typeof maxAge.unref === "function") maxAge.unref();
    },
    cancel() {
      teardown?.();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
