"use client";
// ─── use-price-stream — nghe giá TỪNG GIÂY từ /api/price-stream (SSE) ─────────
// Bảng vị thế / ticker strip trên trang chính + trang Auto chờ poll REST
// 5-30s mới có MARK mới — trong khi chart chính nhảy từng tick nhờ SSE
// /api/stream. Hook này gắn SSE giá nhiều symbol (WS Bybit server-side,
// src/lib/price-hub.ts) và merge vào state `tickers` sẵn có:
//   • giá mới → Ticker.price cập nhật từng giây;
//   • changePct tính lại từ mốc 24h của lần poll REST gần nhất (đúng dấu,
//     không bị "gãy" khi giá nhảy giữa hai lần poll);
//   • reverseAlias: key perp chuẩn (1000PEPEUSDT) copy giá ngược về key legacy
//     (PEPEUSDT) để vị thế lưu tên cũ cũng nhay theo giây.
// Mất kết nối → EventSource tự retry theo spec; server đóng HTTP error thì
// tự ping lại sau 5s (cùng quy tắc sống sót với luồng chart chính).

import { useEffect, useRef, useState } from "react";
import type { Ticker } from "./types";

/** Giá WS mới → merge vào map Ticker cũ (thuần, dùng được cả trong test). */
export function mergeLivePrices(
  prev: Record<string, Ticker>,
  prices: Record<string, number>,
  reverseAlias?: Map<string, string>,
): Record<string, Ticker> {
  let changed = false;
  const next = prev;
  const touch = (sym: string, p: number) => {
    const t = next[sym];
    if (t && Math.abs((t.price ?? 0) - p) < p * 1e-9) return; // không đổi — giữ nguyên object cho React skip
    // mốc 24h từ lần poll REST gần nhất: price cũ / (1 + changePct/100)
    const anchor = t && (t.price ?? 0) > 0 ? t.price / (1 + (t.changePct ?? 0) / 100) : 0;
    next[sym] = {
      ...(t ?? { symbol: sym, changePct: 0 }),
      symbol: t?.symbol ?? sym,
      price: p,
      changePct: anchor > 0 ? (p / anchor - 1) * 100 : (t?.changePct ?? 0),
    };
    changed = true;
  };
  for (const [sym, p] of Object.entries(prices)) {
    if (!p || !(p > 0)) continue;
    touch(sym, p);
    const legacy = reverseAlias?.get(sym);
    if (legacy) touch(legacy, p);
  }
  return changed ? { ...next } : prev;
}

/**
 * Nghe giá từng giây cho một nhóm symbol (key chuỗi "A,B,C" — caller đã
 * dedupe bằng useMemo). `apply` được giữ trong ref nên không cần useMemo
 * callback ở caller. Trả về trạng thái kết nối (đơn giản để badge nếu cần).
 */
export function usePriceStream(symbolsKey: string, apply: (prices: Record<string, number>) => void): boolean {
  const [on, setOn] = useState(false);
  const applyRef = useRef(apply);
  applyRef.current = apply;

  useEffect(() => {
    const key = symbolsKey.trim();
    if (!key) {
      setOn(false);
      return;
    }
    let es: EventSource | null = null;
    let retryTimer: number | null = null;
    let stopped = false;

    const onPrice = (e: MessageEvent) => {
      try {
        const d = JSON.parse(e.data) as { prices?: Record<string, number> };
        if (d?.prices) applyRef.current(d.prices);
      } catch {
        // event bán → skip, luồng vẫn chạy
      }
    };

    const connect = () => {
      if (stopped) return;
      es = new EventSource(`/api/price-stream?symbols=${encodeURIComponent(key)}`);
      es.onopen = () => setOn(true);
      es.onerror = () => {
        setOn(false);
        if (es && es.readyState === EventSource.CLOSED && !stopped) {
          es.close();
          retryTimer = window.setTimeout(connect, 5_000);
        }
        // readyState CONNECTING → browser tự retry theo `retry:` của SSE
      };
      es.addEventListener("hello", () => setOn(true));
      es.addEventListener("price", onPrice as EventListener);
    };

    connect();
    return () => {
      stopped = true;
      if (retryTimer != null) window.clearTimeout(retryTimer);
      es?.close();
      setOn(false);
    };
  }, [symbolsKey]);

  return on;
}
