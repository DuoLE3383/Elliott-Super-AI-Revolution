"use client";

// ─── /auto — Elliott AI Trading Engine console (v0.3.12 redesign) ────────────
// Redesign theo mockup: sidebar trai + topbar (Binance pill · LIVE/DRY-RUN ·
// session · START/STOP ALL) + 4 metric tiles + Strategy Control Center +
// Level-2 Upgrade + AI Agents & Auto Settings (tab) + Positions + Recent
// Trades. LOGIC TRANG GIU NGUYEN tu 0.2.95–0.3.11:
//   · settings/pairs  = localStorage (utp.settings / utp.pairs — same nguon
//     voi dashboard, change o here → dashboard read lai lan after)
//   · cfg book B + books A/C = mot nguon dung chung AutoPanel ↔ StrategyCards;
//     START ALL / STOP ALL doi up Topbar (mot POST sync kem cfg.on + books)
//   · tickers = /api/ticker?symbols=... (30s) · interface language is English
//   · tiles = /api/arena (45s) + /api/autotrade (30s) — LIVE bat then fetch book
//     live, not then gop book dry-run A+B+C+D
// onPickPair: write utp.symbol/utp.interval roi dua ve dashboard open correct cap.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeftRight, Bot, BrainCircuit, Landmark } from "lucide-react";
import { AutoTopbar } from "@/components/auto/topbar";
import { AppHeader } from "@/components/app-header";
import { CommandBrief } from "@/components/auto/command-brief";
import { AutoPanel } from "@/components/auto-panel";
import { BinanceApiCard } from "@/components/binance-api-card";
import { StrategyCards } from "@/components/strategy-cards";
import { Tune2Card } from "@/components/tune2-card";
import { t, type Lang } from "@/lib/i18n";
import { fetchAutoState, loadAutoConfig, saveAutoConfig, AUTO_DEFAULTS, type AutoConfig, type AutoState } from "@/lib/autotrade";
import { usePriceStream, mergeLivePrices } from "@/lib/use-price-stream";
import type { BookStats, EquityPoint, LiveStats } from "@/lib/arena";
import {
  DEFAULT_SETTINGS,
  EngineSettings,
  INTERVALS,
  Interval,
  MAX_CUSTOM_PAIRS,
  MAX_LEVERAGE,
  SYMBOLS,
  Ticker,
  aliasFuturesSymbol,
  migratePairsTo,
} from "@/lib/types";

interface Toast {
  id: number;
  kind: "entry" | "flip" | "error" | "warn" | "wy" | "xgb" | "success";
  side?: "LONG" | "SHORT";
  text: string;
}

/** ban thu gon of GET /api/arena — du cho tiles */
interface ArenaTiles {
  a: BookStats;
  b: BookStats;
  c: BookStats;
  live: LiveStats;
  aEquity?: EquityPoint[];
  bEquity?: EquityPoint[];
  cEquity?: EquityPoint[];
}

interface EngineLite {
  cfg?: { on?: boolean };
  books?: { a: boolean; c: boolean; d?: boolean };
  live?: { on: boolean; keys: boolean };
  wyckoff?: { breadth: number | null; status: string };
}

export default function AutoPage() {
  const router = useRouter();

  const lang: Lang = "en";

  // ── settings + custom pairs — same nguon localStorage voi dashboard ────────
  const [settings, setSettings] = useState<EngineSettings>(DEFAULT_SETTINGS);
  const [customPairs, setCustomPairs] = useState<string[]>([]);
  const [uniPairs, setUniPairs] = useState<string[]>([]);
  const hydratedRef = useRef(false);

  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        const s = localStorage.getItem("utp.settings");
        if (s) {
          let parsed = JSON.parse(s) as Partial<EngineSettings>;
          // one-time legacy fix (gate v2) — y het dashboard, giu 2 trang dong bo
          if (localStorage.getItem("utp.gate.v2") !== "1") {
            localStorage.setItem("utp.gate.v2", "1");
            parsed = { ...parsed, smaFilter: false };
            localStorage.setItem("utp.settings", JSON.stringify(parsed));
          }
          setSettings({ ...DEFAULT_SETTINGS, ...parsed });
        }
        const p = localStorage.getItem("utp.pairs");
        if (p) {
          const arr = JSON.parse(p);
          if (Array.isArray(arr)) {
            // migrate legacy spot names → perp listing, skip pair het perp
            const migrated = migratePairsTo(
              arr.filter((x: unknown): x is string => typeof x === "string"),
            ).slice(0, MAX_CUSTOM_PAIRS);
            setCustomPairs(migrated);
            if (JSON.stringify(migrated) !== JSON.stringify(arr)) {
              localStorage.setItem("utp.pairs", JSON.stringify(migrated));
            }
          }
        }
      } catch {
        // localStorage hong → dung DEFAULT, not dead trang
      } finally {
        hydratedRef.current = true;
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  // persist after when hydrate xong (dUng write de before when read)
  useEffect(() => {
    if (hydratedRef.current) localStorage.setItem("utp.settings", JSON.stringify(settings));
  }, [settings]);
  useEffect(() => {
    if (hydratedRef.current) localStorage.setItem("utp.pairs", JSON.stringify(customPairs));
  }, [customPairs]);

  // UNIVERSE TOP 50 - merge dap uni rank (engineSnapshot.universe.rows) vao
  // danh sach pair cua trang; Scan all tinh tren danh sach nay. Doc lai 10p.
  useEffect(() => {
    let dead = false;
    const pull = () => {
      void fetch("/api/engine", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const rows = d?.universe?.rows;
          if (Array.isArray(rows) && !dead) {
            const syms = rows
              .map((r: { symbol?: string }) => String(r?.symbol ?? ""))
              .filter(Boolean)
              .slice(0, 50);
            setUniPairs(syms);
          }
        })
        .catch(() => {});
    };
    pull();
    const iv = window.setInterval(pull, 10 * 60_000);
    return () => {
      dead = true;
      window.clearInterval(iv);
    };
  }, []);

  // ── cfg book B — NGUON DUY NHAT o trang: AutoPanel + StrategyCards + Topbar
  // same change mot state; persist utp.auto nhu old (same key voi dashboard).
  // `on` is HYDRATE tu engine luc mount (engine is nguon that of start/stop).
  const [cfg, setCfg] = useState<AutoConfig>(AUTO_DEFAULTS);
  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        setCfg(loadAutoConfig());
      } catch {
        setCfg(AUTO_DEFAULTS);
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, []);
  // already has thao tac before when engine tra loi hydrate? → KHONG write de lua chon
  const interactedRef = useRef(false);
  const patchCfg = useCallback((patch: Partial<AutoConfig>) => {
    interactedRef.current = true;
    setCfg((prev) => {
      const next = { ...prev, ...patch };
      saveAutoConfig(next);
      return next;
    });
    // on la hanh dong tuyen minh (toggle B / START-STOP ALL) — gui ngay, top-level
    if (typeof patch.on === "boolean") {
      void fetch("/api/engine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync", on: patch.on }),
      }).catch(() => undefined);
    }
  }, []);

  // ── books A/C — boot: read TRANG THAI THAT tu engine (GET /api/engine) before
  // when AutoPanel sync lan dau (0.2.98). interactedRef giu lua chon user.
  const [books, setBooks] = useState<{ a: boolean; c: boolean; d: boolean }>({ a: true, c: true, d: true });
  const [booksReady, setBooksReady] = useState(false);
  const [engLite, setEngLite] = useState<EngineLite | null>(null);
  useEffect(() => {
    let alive = true;
    const hydrate = async (): Promise<void> => {
      try {
        const res = await fetch("/api/engine", { cache: "no-store" });
        if (res.ok && alive) {
          const j = (await res.json()) as EngineLite;
          if (alive) setEngLite(j);
          if (!interactedRef.current) {
            if (j.books) setBooks({ a: j.books.a === true, c: j.books.c === true, d: j.books.d === true });
            const on = j.cfg?.on;
            if (typeof on === "boolean") {
              setCfg((prev) => {
                if (prev.on === on) return prev;
                const next = { ...prev, on };
                saveAutoConfig(next);
                return next;
              });
            }
          }
        }
      } catch {
        /* engine not yet tra loi → giu default */
      }
      if (alive) setBooksReady(true); // open khoa sync ke ca when fetch error
    };
    void hydrate();
    // poll nhe 10s — giu pill LIVE/DRY-RUN + breadth above Topbar tuoi
    const id = window.setInterval(() => void hydrate(), 10_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);
  const patchBooks = useCallback((patch: { a?: boolean; c?: boolean; d?: boolean }) => {
    interactedRef.current = true;
    setBooks((prev) => ({ ...prev, ...patch }));
  }, []);

  // ── toasts — same kieu dang voi dashboard ──────────────────────────
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);
  const pushToast = useCallback((toast: Omit<Toast, "id">) => {
    const id = ++toastSeq.current;
    setToasts((list) => [...list.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((list) => list.filter((x) => x.id !== id));
    }, 7000);
  }, []);
  // refs cho setAll / hieu ung — tranh stale closure
  const pushToastRef = useRef(pushToast);
  useEffect(() => {
    pushToastRef.current = pushToast;
  }, [pushToast]);
  const langRef = useRef<Lang>("en");

  // ── START ALL / STOP ALL (0.2.98 logic, doi up Topbar): ca 3 book A/B/C mot
  // luot — mot POST sync duy most kem cfg.on (book B) + books (book A/C); LIVE
  // mirror not dung toi (liveStart/liveStop is hanh dong rieng).
  const setAll = useCallback(
    async (on: boolean) => {
      interactedRef.current = true;
      patchBooks({ a: on, c: on, d: on });
      patchCfg({ on });
      // STOP ALL tat ca: ke ca FLASH (an toan truoc khi bat LIVE — flash x lev
      // tick nhanh se mirror thanh lenh that). START ALL khong bat flash.
      if (!on) {
        void fetch("/api/flash", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ on: false }),
        }).catch(() => undefined);
      }
      try {
        const res = await fetch("/api/engine", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "sync", books: { a: on, c: on, d: on }, cfg: { on }, on }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch {
        pushToastRef.current({ kind: "error", text: t(langRef.current, "strat.syncFail") });
      }
    },
    [patchBooks, patchCfg],
  );

  const allPairs = useMemo(() => {
    const extra = customPairs.filter((c) => !(SYMBOLS as readonly string[]).includes(c));
    const uni = uniPairs.filter((c) => !(SYMBOLS as readonly string[]).includes(c) && !extra.includes(c));
    return [...SYMBOLS, ...extra, ...uni].slice(0, 50); // HARD TOP 50 pairs
  }, [customPairs, uniPairs]);

  const [auto, setAuto] = useState<AutoState | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const st = await fetchAutoState();
        if (alive) setAuto(st);
      } catch {
        /* giu old */
      }
    };
    void load();
    const id = window.setInterval(() => void load(), 30_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  // ── tickers 24h cho bang universe of AutoPanel (30s) ─────────────────────
  const [tickers, setTickers] = useState<Record<string, Ticker>>({});
  // PATCH 3 - HIEN THI ONLY: pairListKey cong symbol lenh mo book B (auto.opens)
  // de /api/ticker tra ve MARK live cho lenh engine mo ngoai watchlist.
  // Khong doi stake / settle / pnl, chi them symbol vao danh sach fetch ticker.
  const openSymbols = useMemo(() => {
    const list = auto?.opens ?? (auto?.open ? [auto.open] : []);
    return list.map((o) => o.symbol).filter(Boolean);
  }, [auto]);
  // PATCH 3b - HIEN THI ONLY: symbol lenh mo A/C/D (booksOpen) de lay MARK live
  // CHZUSDT SHORT dang o book A, khong co in auto.opens (book B) nen patch 3 chua cover.
  // Chi them symbol vao danh sach fetch ticker, khong doi stake / settle / pnl.
  const [booksOpenSymbols, setBooksOpenSymbols] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/books-open", { cache: "no-store" });
        if (!res.ok) return;
        const j = (await res.json()) as Record<string, Array<{ symbol?: string }>>;
        if (!alive) return;
        const syms = [...(j.a ?? []), ...(j.c ?? []), ...(j.d ?? [])].map((o) => o.symbol).filter(Boolean) as string[];
        setBooksOpenSymbols((prev) => (JSON.stringify(prev) === JSON.stringify(syms) ? prev : syms));
      } catch {
        /* giu cu */
      }
    };
    void load();
    const id = window.setInterval(() => void load(), 30_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);
  const pairListKey = useMemo(
    // UU TIEN symbol vi the mo len DAU — /api/ticker cap 80 (cu) cat phan duoi,
    // opens o cuoi danh sach nen bi cut -> Mark dong bang o entry. Vi the moi
    // quan trong hon watchlist: opens truoc, watchlist sau.
    () => [...new Set([...openSymbols, ...booksOpenSymbols, ...allPairs])].join(","),
    [allPairs, openSymbols, booksOpenSymbols],
  );
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/ticker?symbols=${encodeURIComponent(pairListKey)}`, { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as { tickers: Ticker[] };
        if (!alive) return;
        const map: Record<string, Ticker> = {};
        for (const tk of json.tickers) map[tk.symbol] = tk;
        // backfill alias nguoc — vi the luu ten spot legacy (PEPEUSDT) nhung
        // response chua symbol perp (1000PEPEUSDT); khong backfill thi lookup
        // hun -> Mark = entry (STALE).
        for (const s of pairListKey.split(",")) {
          const al = aliasFuturesSymbol(s);
          if (al && al !== s && map[al] && !map[s]) map[s] = map[al];
        }
        setTickers(map);
      } catch {
        // giu gia tri old qua error thoang qua
      }
    };
    void load();
    const id = window.setInterval(() => void load(), 5000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [pairListKey]);

  // ── PRICE STREAM — giá từng giây từ WS chính (Mark/PnL vị thế nhảy realtime) ──
  // Poll REST 5s ở trên vẫn giữ: nó cung cấp changePct/high/low mốc 24h và là
  // fallback khi SSE đứt. Giá WS merge đè price từng giây giữa hai lần poll —
  // bảng vị thế (auto-panel-positions dùng tickers[symbol].price làm Mark) nhay
  // realtime như chart chính. Symbol perp chuẩn (1000PEPEUSDT) copy ngược giá
  // về key legacy (PEPEUSDT) để lệnh lưu tên cũ cũng cập nhật theo giây.
  const reverseAlias = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of pairListKey.split(",")) {
      const al = aliasFuturesSymbol(s);
      if (al && al !== s) m.set(al, s);
    }
    return m;
  }, [pairListKey]);
  usePriceStream(pairListKey, (prices) => {
    setTickers((prev) => mergeLivePrices(prev, prices, reverseAlias));
  });

  // ── du lieu tiles: arena (45s) + autotrade (30s) ───────────────────────────
  const [arena, setArena] = useState<ArenaTiles | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/arena", { cache: "no-store" });
        if (res.ok && alive) setArena((await res.json()) as ArenaTiles);
      } catch {
        /* giu old */
      }
    };
    void load();
    const id = window.setInterval(() => void load(), 45_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);



  // ── the cau hinh Binance API — open/close tu pill o Topbar ────────────────────
  const [apiCardOpen, setApiCardOpen] = useState(false);
  const toggleApiCard = useCallback(() => setApiCardOpen((v) => !v), []);

  // ── AutoPanel callbacks ────────────────────────────────────────────────────
  // onPickPair: chon cap o panel → open dashboard correct cap/khung ngay
  const handlePickPair = useCallback(
    (sym: string, itv: string) => {
      const alias = aliasFuturesSymbol(sym) ?? sym;
      try {
        if (alias && /^[A-Z0-9]{5,20}$/.test(alias)) localStorage.setItem("utp.symbol", alias);
        if ((INTERVALS as readonly string[]).includes(itv)) localStorage.setItem("utp.interval", itv as Interval);
      } catch {
        /* private mode */
      }
      router.push("/");
    },
    [router],
  );

  const [historySlot, setHistorySlot] = useState<HTMLElement | null>(null);

  const liveOn = engLite?.live?.on === true;
  const breadth = engLite?.wyckoff?.breadth ?? null;
  const opensCount = auto?.opens?.length ?? (auto?.open ? 1 : 0);

  return (
    <div className="relative flex min-h-screen flex-col bg-[#05070d] font-mono text-zinc-200 lg:h-screen lg:overflow-hidden">
      {/* DESK-CHROME: nen + CRT glow giong /desk */}
      <div className="crt-glow pointer-events-none fixed inset-0 z-0" aria-hidden="true" />
      {/* nav dung chung 5 trang — above same, full width */}
      <AppHeader />

      <div className="flex min-h-0 flex-1">
      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <AutoTopbar
          liveOn={liveOn}
          dryOn={cfg.on}
          breadth={breadth}
          notifCount={opensCount}
          onStartAll={() => void setAll(true)}
          onStopAll={() => void setAll(false)}
          onToggleApiCard={toggleApiCard}
          apiCardOpen={apiCardOpen}
          onLiveNote={(ok, note) => pushToastRef.current({ kind: ok ? "success" : "error", text: note })}
        />

        <main className="flex min-h-0 flex-1 flex-col gap-2.5 px-2 py-2.5 sm:px-3 lg:h-[calc(100dvh-96px)] lg:overflow-hidden">{/* AUTOCOL4-MAIN */}
          <div className="shrink-0 space-y-2.5">
            {apiCardOpen && <BinanceApiCard lang={lang} />}
            <CommandBrief dryOn={cfg.on} liveOn={liveOn} />
          </div>

          <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-2.5 lg:grid-cols-2">{/* AUTOCOL2 AUTOCOL4-RATIO */}
          <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto desk-scroll lg:[zoom:0.9]">{/* AUTOCOL2-L AUTOCOL3-SLOT AUTOCOL5 */}
            <div ref={setHistorySlot} className="shrink-0" />
          <div className="shrink-0">{/* FLOW1COL */}
            <StrategyCards
              lang={lang}
              cfgOn={cfg.on}
              onCfgPatch={(patch) => patchCfg(patch as Partial<AutoConfig>)}
              onCfgToggle={(on) => patchCfg({ on })}
              books={books}
              onToggleBooks={patchBooks}
              onPushToast={pushToast}
            />
          </div>

          <div className="shrink-0">{/* FLOW1COL */}
            <Tune2Card
              lang={lang}
              onBcfgApplied={(patch) => patchCfg(patch as Partial<AutoConfig>)}
              pushToast={pushToast}
            />
          </div>

          </div>{/* AUTOCOL2-L-END */}
          <div className="min-h-0 overflow-y-auto rounded-md border border-white/10 bg-black/70 p-2.5 desk-scroll lg:[zoom:0.78]">{/* AUTOCOL2-R AUTOCOL4-ZOOM AUTOCOL5 */}
              <AutoPanel
                lang={lang}
                pairs={allPairs}
                leverage={settings.leverage}
                onLeverageChange={(lev) =>
                  setSettings((s) => ({ ...s, leverage: Math.max(1, Math.min(MAX_LEVERAGE, Math.round(lev) || 1)) }))
                }
                tickers={tickers}
                settings={settings}
                cfg={cfg}
                onCfgChange={patchCfg}
                books={books}
                syncReady={booksReady}
                onPickPair={handlePickPair}
                pushToast={pushToast}
                historySlot={historySlot}
              />
            </div>
          </div>{/* AUTOCOL2-END */}
        </main>
      </div>

      {/* ── Toasts — giong dashboard ─────────────────────────────────────── */}
      <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`pointer-events-auto rounded-lg border px-3.5 py-2.5 shadow-lg backdrop-blur ${
              toast.kind === "flip"
                ? "border-zinc-600 bg-[#020617]/90"
                : toast.kind === "warn"
                  ? "border-amber-600 bg-amber-950/90"
                  : toast.kind === "wy"
                    ? "border-violet-700 bg-violet-950/90"
                    : toast.kind === "xgb"
                      ? "border-teal-600 bg-teal-950/90"
                      : toast.kind === "error"
                        ? "border-rose-700 bg-rose-950/90"
                        : toast.side === "LONG"
                          ? "border-emerald-700 bg-emerald-950/90"
                          : "border-rose-700 bg-rose-950/90"
            }`}
            role="status"
          >
            <p className="flex items-start gap-2 text-xs leading-relaxed text-zinc-100">
              {toast.kind === "flip" && <ArrowLeftRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" />}
              {toast.kind === "warn" && <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />}
              {toast.kind === "wy" && <Landmark className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-400" />}
              {toast.kind === "xgb" && <BrainCircuit className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-400" />}
              <span>{toast.text}</span>
            </p>
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}

// ── Analytics — fetch /api/autotrade rieng (30s): component thuan display
//    nhan AutoState; fetch tach khoi AutoPanel to not poll kep.
