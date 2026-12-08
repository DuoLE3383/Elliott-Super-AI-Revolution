// ─── price-hub — lastPrice TỪNG GIÂY cho NHIỀU symbol qua MỘT kết nối WS ──────
// Server bám 1 websocket Bybit linear duy nhất, subscribe topic tickers.{sym}
// cho mỗi symbol có người nghe, và flush map giá mỗi giây (LIVE_FLUSH_MS) tới
// subscribers qua callback. Mục đích: bảng vị thế / ticker strip / watchlist
// cập nhật MARK từng giây (giống chart chính) thay vì chờ poll REST 5-30s.
//
// • Node 18/20 không có WebSocket global → tự rơi về REST: 1 request
//   fetchBoard24h() (board 24h cả sàn) lấy giá cho TẤT CẢ symbol cùng lúc,
//   POLL_MS/lần — không phải N request như per-symbol poll.
// • Watchdog: WS im quá STALE_MS → close + reconnect (resubscribe đủ topic);
//   fail 2 lần → downgrade poll (luồng giá vẫn chạy, chỉ chậm hơn).
// • Ref-count theo symbol: người nghe cuối rời đi → unsubscribe topic, hết
//   toàn bộ người nghe → đóng WS + dọn timer (an toàn gọi 2 lần).
// • Dependency-free (chỉ klines-direct + params) để esbuild bundle được,
//   cùng quy tắc với live-stream.ts.

import { fetchBoard24h } from "./klines-direct";
import { LIVE_FLUSH_MS } from "./params";

const BYBIT_WS = "wss://stream.bybit.com/v5/public/linear";
const POLL_MS = 2_500; // REST fallback: 1 request board cho cả sàn
const PING_MS = 20_000;
const STALE_MS = 60_000;
const RETRY_MAX = 2;

type Listener = (prices: Record<string, number>) => void;

interface Hub {
  mode: "off" | "ws" | "poll";
  ws: WebSocket | null;
  tries: number;
  openedAt: number;
  lastMsgAt: number;
  pingTimer: ReturnType<typeof setInterval> | null;
  wdTimer: ReturnType<typeof setInterval> | null;
  flushTimer: ReturnType<typeof setInterval> | null;
  pollTimer: ReturnType<typeof setTimeout> | null;
  topics: Map<string, number>; // symbol → refcount người nghe
  listeners: Set<Listener>;
  prices: Map<string, number>;
}

// globalThis guard — dev hot-reload tạo module mới nhưng muốn giữ 1 socket
const g = globalThis as unknown as { __ellPriceHub?: Hub };

function hub(): Hub {
  if (!g.__ellPriceHub) {
    g.__ellPriceHub = {
      mode: "off",
      ws: null,
      tries: 0,
      openedAt: 0,
      lastMsgAt: 0,
      pingTimer: null,
      wdTimer: null,
      flushTimer: null,
      pollTimer: null,
      topics: new Map(),
      listeners: new Set(),
      prices: new Map(),
    };
  }
  return g.__ellPriceHub;
}

function flush(): void {
  const h = hub();
  if (h.listeners.size === 0) return;
  const out: Record<string, number> = {};
  for (const sym of h.topics.keys()) {
    const p = h.prices.get(sym);
    if (p && p > 0) out[sym] = p;
  }
  for (const fn of h.listeners) {
    try {
      fn(out);
    } catch {
      // listener lỗi — không làm chết hub
    }
  }
}

function subscribeTopics(symbols: string[]): void {
  const h = hub();
  if (h.mode !== "ws" || !h.ws || h.ws.readyState !== WebSocket.OPEN) return;
  try {
    h.ws.send(JSON.stringify({ op: "subscribe", args: symbols.map((s) => `tickers.${s}`) }));
  } catch {
    // onclose sẽ xử lý reconnect
  }
}

function unsubscribeTopics(symbols: string[]): void {
  const h = hub();
  if (h.mode !== "ws" || !h.ws || h.ws.readyState !== WebSocket.OPEN) return;
  try {
    h.ws.send(JSON.stringify({ op: "unsubscribe", args: symbols.map((s) => `tickers.${s}`) }));
  } catch {
    // bỏ qua — socket đang chết
  }
}

function connect(): void {
  const h = hub();
  if (h.mode === "off" || h.topics.size === 0) return;
  if (typeof WebSocket !== "function") {
    downgradeToPoll();
    return;
  }
  let sock: WebSocket;
  try {
    sock = new WebSocket(BYBIT_WS);
  } catch {
    downgradeToPoll();
    return;
  }
  h.ws = sock;
  h.lastMsgAt = 0; // chưa nhận message nào trên socket mới
  sock.onopen = () => {
    if (h.ws !== sock) return;
    h.tries = 0;
    h.openedAt = Date.now();
    h.lastMsgAt = h.openedAt;
    subscribeTopics([...h.topics.keys()]);
    if (h.pingTimer) clearInterval(h.pingTimer);
    h.pingTimer = setInterval(() => {
      try {
        sock.send(JSON.stringify({ op: "ping" }));
      } catch {
        // onclose xử lý
      }
    }, PING_MS);
  };
  sock.onmessage = (ev: MessageEvent) => {
    if (h.ws !== sock) return;
    h.lastMsgAt = Date.now();
    try {
      const j = JSON.parse(String(ev.data)) as {
        topic?: string;
        data?: { symbol?: string; lastPrice?: string } | Array<{ symbol?: string; lastPrice?: string }>;
      };
      if (!j?.topic?.startsWith("tickers.") || !j.data) return;
      const rows = Array.isArray(j.data) ? j.data : [j.data];
      for (const r of rows) {
        const p = Number(r?.lastPrice);
        const sym = (r?.symbol ?? j.topic.slice("tickers.".length)).toUpperCase();
        if (sym && p > 0) h.prices.set(sym, p);
      }
    } catch {
      // frame bán → skip
    }
  };
  sock.onclose = () => {
    if (h.ws !== sock) return;
    if (h.pingTimer) {
      clearInterval(h.pingTimer);
      h.pingTimer = null;
    }
    h.ws = null;
    if (++h.tries <= RETRY_MAX) {
      setTimeout(() => connect(), 3_000);
    } else {
      downgradeToPoll();
    }
  };
  sock.onerror = () => {
    try {
      sock.close();
    } catch {
      // onclose xử lý tiếp
    }
  };
}

function startTimers(): void {
  const h = hub();
  if (!h.flushTimer) h.flushTimer = setInterval(flush, LIVE_FLUSH_MS);
  if (!h.wdTimer) {
    // watchdog — 5s/lần: WS im quá STALE_MS (đã từng có dữ liệu) hoặc quá lâu
    // sau khi mở mà không nhận gì (proxy chặn frame) → close để reconnect;
    // hết số lần thử → poll.
    h.wdTimer = setInterval(() => {
      if (h.mode !== "ws" || !h.ws) return;
      const silentFor = Date.now() - (h.lastMsgAt || h.openedAt || Date.now());
      if (silentFor > STALE_MS) {
        try {
          h.ws.close();
        } catch {
          // onclose xử lý
        }
      }
    }, 5_000);
  }
}

/** REST fallback — 1 request board 24h cho cả sàn, chắt giá của symbol đang nghe. */
function pollOnce(): void {
  const h = hub();
  if (h.mode !== "poll" || h.topics.size === 0) return;
  void (async () => {
    try {
      const board = await fetchBoard24h();
      for (const sym of h.topics.keys()) {
        const row = board.get(sym);
        const p = Number(row?.price);
        if (p > 0) h.prices.set(sym, p);
      }
    } catch {
      // sàn lỗi → nhịp sau thử lại
    }
    if (h.mode === "poll" && h.topics.size > 0) {
      if (h.pollTimer) clearTimeout(h.pollTimer);
      h.pollTimer = setTimeout(pollOnce, POLL_MS);
    }
  })();
}

function downgradeToPoll(): void {
  const h = hub();
  if (h.mode === "poll") return;
  h.mode = "poll";
  try {
    h.ws?.close();
  } catch {
    // đã đóng
  }
  h.ws = null;
  if (h.pingTimer) {
    clearInterval(h.pingTimer);
    h.pingTimer = null;
  }
  pollOnce();
}

/**
 * Đăng ký nghe giá cho một nhóm symbol. Mỗi LIVE_FLUSH_MS callback nhận
 * { [SYMBOL]: lastPrice } của các symbol đang có giá. Trả về hàm dọn dẹp —
 * an toàn gọi 2 lần; người nghe cuối rời đi thì hub tắt hẳn (đóng WS, dọn timer).
 */
export function subscribePrices(symbols: string[], fn: Listener): () => void {
  const h = hub();
  const clean = [...new Set(symbols.map((s) => s.toUpperCase()))].filter((s) => /^[A-Z0-9]{5,20}$/.test(s));
  h.listeners.add(fn);
  const fresh: string[] = [];
  for (const sym of clean) {
    const n = h.topics.get(sym) ?? 0;
    h.topics.set(sym, n + 1);
    if (n === 0) fresh.push(sym);
  }
  if (h.mode === "off") {
    h.mode = typeof WebSocket === "function" ? "ws" : "poll";
    if (h.mode === "poll") pollOnce();
    else connect();
    startTimers();
  } else if (fresh.length) {
    subscribeTopics(fresh);
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    h.listeners.delete(fn);
    const drop: string[] = [];
    for (const sym of clean) {
      const n = (h.topics.get(sym) ?? 1) - 1;
      if (n <= 0) {
        h.topics.delete(sym);
        h.prices.delete(sym);
        drop.push(sym);
      } else {
        h.topics.set(sym, n);
      }
    }
    if (drop.length) unsubscribeTopics(drop);
    if (h.topics.size === 0) {
      // người nghe cuối rời đi — tắt hẳn hub
      h.mode = "off";
      try {
        h.ws?.close();
      } catch {
        // đã đóng
      }
      h.ws = null;
      if (h.pingTimer) clearInterval(h.pingTimer);
      if (h.wdTimer) clearInterval(h.wdTimer);
      if (h.flushTimer) clearInterval(h.flushTimer);
      if (h.pollTimer) clearTimeout(h.pollTimer);
      h.pingTimer = h.wdTimer = h.flushTimer = h.pollTimer = null;
      h.tries = 0;
    }
  };
}
