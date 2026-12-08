"use client";

// ─── /ai — AI & Settings hub ─────────────────────────────────────────────────
// Answers three questions:
//   1. Is the system healthy — live engine config + LLM Risk Officer status
//   2. How much data has the AI learned (DB runs + dry-run lessons)
//   3. System settings — IN A POPUP (header "Settings" button, 0.2.76):
//      tab "System" = params.ts safe set edited in place (db/params-override.json,
//      effective next tick) · tab "LLM" = Risk Officer connection (URL/model/
//      timeout/fail-closed). Nothing editable sits in the long page body anymore.
// Data: GET /api/ai-info — read-only, manual refresh + auto every 60s.
// 0.2.84 — gom 7 card thanh 4 chuong + FlowMap hang pill (line 20px too be).
// 0.2.85 — LAM LAI THEO FEEDBACK "ket qua kha te · line must CHAY ro · noi
// dung still dan trai":
//   (1) PipeMap (components/pipe-map.tsx): so do chu S 2 hang SVG — line dien
//       chay theo huong mui ten, node in progress suy dien glow + halo; bam node →
//       tram TU MO + cuon + phat sang; node Settings MO POPUP.
//   (2) Stage accordion (components/stage-panel.tsx): 8 tram gon mac dinh thu
//       gon (tram = 1 hang: dot + ten + so headline, bam new open chi tiet) →
//       trang vua 1-2 man hinh, het dan trai; nut "Mo all / Thu gon".

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ParamsEditor } from "@/components/params-editor";
import { PipeMap, type PipeNodeDef, type PipeTone } from "@/components/pipe-map";
import { AppHeader } from "@/components/app-header";
import { Stage } from "@/components/stage-panel";
import { t, type Lang } from "@/lib/i18n";
import { loadAutoConfig, saveAutoConfig } from "@/lib/autotrade";
import { fetchDiveReports, type DiveReportRow } from "@/lib/history";
import { DEFAULT_SETTINGS, migratePairsTo, type EngineSettings } from "@/lib/types";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  BrainCircuit,
  ChevronDown,
  ChevronUp,
  Crown,
  Database,
  Dna,
  FlaskConical,
  History,
  Loader2,
  RefreshCw,
  ShieldCheck,
  ShieldX,
  SlidersHorizontal,
  Target,
  UploadCloud,
  ScrollText,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";

interface RunRow {
  id: string;
  symbol: string;
  interval: string;
  kind: string;
  samples: number;
  valSamples: number;
  acc: number;
  auc: number;
  logloss: number;
  trees: number;
  horizon: number;
  params: { lr?: number; depth?: number; lambda?: number } | null;
  applied: boolean;
  createdAt: string;
}

interface ChampionRow {
  symbol: string;
  interval: string;
  acc: number;
  auc: number;
  params: { lr?: number; depth?: number; lambda?: number } | null;
  createdAt: string;
}

interface LlmTestInfo {
  ok: boolean;
  verdict: { verdict: "go" | "skip"; confidence: number; reasons: string[]; ms: number } | null;
  raw: string;
  detail: string;
  prompt: string;
  url: string;
  model: string;
  ms: number;
  bodySnippet?: string;
  /** setup dung cho lan test this — THAT (top scan engine) hay GIA mau */
  setupSource?: string;
}

interface KnobGroup {
  name: string;
  note: string;
  items: [string, unknown][];
}

interface RelBucket {
  label: string;
  n: number;
  wins: number;
  /** win rate %, -1 = not yet has mau */
  wr: number;
}

interface AutopsyRow {
  symbol: string;
  interval: string;
  side: string;
  exitKind: string | null;
  pnlPct: number | null;
  exitTime: string | null;
  tag: string;
  why: string[];
  lesson: string;
  ev: { mfePct?: number; maePct?: number; rMultiple?: number; durMin?: number } | null;
}

interface AiInfo {
  runs: RunRow[];
  champions: ChampionRow[];
  autoStats: { opened: number; closed: number; wins: number; lessonSamples: number; lessonWeight: number };
  /** giai phau trade (0.2.28) — tong + 8 bai gan most, win lan loss */
  autopsies?: { n: number; recent: AutopsyRow[]; error: boolean };
  reliability: {
    trades: { n: number; buckets: RelBucket[] };
    phe: { n: number; buckets: RelBucket[] };
    errors: { trades: boolean; phe: boolean };
  };
  db: { runsError: boolean };
  build: string;
  engine: {
    synced: boolean;
    syncedAt: number | null;
    pairs: number;
    cfg: {
      minAuc: number;
      minAcc: number;
      minScore: number;
      leverage: number;
      /** AutoConfig.riskPct — % equity each trade */
      riskPct: number;
      dcaMax: number;
      cooldownMin: number;
      llmUrl: string;
      llmModel: string;
      whaleFilter: boolean;
      broadcast: boolean;
      runTf: string[];
    } | null;
    workers: { pool: number; bundled: boolean };
    telegram: boolean;
    leverage: number;
    llmLast: { symbol: string; interval: string; side: string; verdict: string; reason: string; ms: number; at: number } | null;
    cycle: { lastAt: number; status: string; nextAt: number };
  } | null;
  llm: {
    url: string;
    /** "env" | "engine" | "default" — URL in progress an tu nguon nao */
    urlSource?: string;
    ping: { ok: boolean; ms: number; detail?: string };
    failClosed: boolean;
  };
  knobs: KnobGroup[];
}

interface EvoMetrics {
  trades: number;
  winRate: number;
  expectancy: number;
  maxDd: number;
}

interface EvoLabCfg {
  slPct: number;
  tpPct: number;
  atrKey: number;
  atrPeriod: number;
  smaFilter: boolean;
  smaPeriod: number;
}

interface EvoInfo {
  on: boolean;
  llmLane: boolean;
  roundMin: number;
  cooldownH: number;
  watchN: number;
  minTrades: number;
  margin: number;
  active: {
    id: string;
    at: string;
    combo: string;
    name: string;
    detail: string;
    cfgBefore: EvoLabCfg | null;
    cfgAfter: EvoLabCfg | null;
    metrics: { base?: EvoMetrics; best?: EvoMetrics } | null;
  } | null;
  watch: { n: number; need: number } | null;
  history: { at: string; combo: string; decision: string; name: string; detail: string; cfgAfter: string; cfgBefore: string; metrics: string | null }[];
}

/** LabConfig → 1 dong gon cho UI */
const evoCfg = (c: EvoLabCfg | null): string =>
  c ? `SL ${c.slPct}% · TP ${c.tpPct}% · UT ${c.atrKey}·${c.atrPeriod} · SMA${c.smaFilter ? c.smaPeriod : "off"}` : "—";

const evoBadge = (d: string): string =>
  d === "promote"
    ? "border-emerald-800 bg-emerald-950/40 text-emerald-300"
    : d === "revert"
      ? "border-amber-800 bg-amber-950/40 text-amber-300"
      : d === "confirm"
        ? "border-teal-800 bg-teal-950/40 text-teal-300"
        : d === "error"
          ? "border-rose-800 bg-rose-950/40 text-rose-300"
          : "border-zinc-700 bg-zinc-900 text-zinc-400";

const hyper = (p: { lr?: number; depth?: number; lambda?: number } | null): string =>
  p ? `lr ${p.lr ?? "—"} · d${p.depth ?? "—"} · λ${p.lambda ?? "—"}` : "—";

/** mau verdict: go = xanh, skip = do, unreachable = vang */
const verdictCls = (v: string): string =>
  v === "go" ? "text-emerald-400" : v === "skip" ? "text-rose-400" : "text-amber-400";

/** 300000ms → "300s" — read fast hon ms tho above dong "Latest review" */
const fmtMs = (ms: number): string => (ms >= 1000 ? `${(ms / 1000).toFixed(ms % 1000 ? 1 : 0)}s` : `${ms}ms`);

/** AN duong dan LLM above UI (anh chup will lo IP noi bo) — only current local/remote */
const llmScope = (url: string): string => {
  if (!url) return "—";
  try {
    const host = new URL(url).hostname;
    return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|localhost|::1)$/i.test(host) ? "local" : "remote";
  } catch {
    return "remote";
  }
};

// 0.2.85 — 8 tram accordion (thu tu = luong xu ly AI; "ai-about" not has node
// above so do — accordion cuoi trang)
const AI_STAGE_IDS = [
  "ai-data",
  "ai-rel",
  "ai-engine",
  "ai-llm",
  "ai-autopsy",
  "ai-evo",
  "ai-dive",
  "ai-about",
] as const;

// hex each tone cho right rail of PipeMap (giu dong bo bang C in pipe-map.tsx)
const RAIL_TONE: Record<PipeTone, string> = {
  cyan: "#22d3ee",
  sky: "#38bdf8",
  violet: "#a78bfa",
  amber: "#fbbf24",
  emerald: "#34d399",
  rose: "#fb7185",
  orange: "#fb923c",
  indigo: "#818cf8",
  fuchsia: "#e879f9",
  blue: "#60a5fa",
  teal: "#2dd4bf",
  zinc: "#a1a1aa",
};

export default function AiPage() {
  const lang: Lang = "en";
  const [data, setData] = useState<AiInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [at, setAt] = useState(0);
  const [syncState, setSyncState] = useState<"idle" | "sending" | "ok" | "fail">("idle");
  const [champAll, setChampAll] = useState(false);
  const [llmTest, setLlmTest] = useState<LlmTestInfo | null>(null);
  const [llmTestBusy, setLlmTestBusy] = useState(false);
  // editable LLM setup (synced to engine via /api/engine) — 0.2.76 live in
  // tab "LLM" of popup Settings (gia tri still seed tu localStorage + engine)
  const [llmDraftUrl, setLlmDraftUrl] = useState("");
  const [llmDraftModel, setLlmDraftModel] = useState("local");
  const [llmDraftTimeout, setLlmDraftTimeout] = useState(90);
  const [llmDraftFailClosed, setLlmDraftFailClosed] = useState(false);
  const [llmSaveState, setLlmSaveState] = useState<"idle" | "saving" | "ok" | "fail">("idle");

  // 0.2.76 — Settings popup: tab mac dinh is tham so he thong; card LLM bam
  // "Cau hinh LLM" then open thang tab LLM.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"system" | "llm">("system");
  /** 0.2.85 — tram in progress open (accordion) + tram in progress phat vong sang */
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [flash, setFlash] = useState<string | null>(null);

  /** toggle 1 tram accordion */
  const toggleStage = useCallback((id: string) => {
    setOpen((o) => ({ ...o, [id]: !o[id] }));
  }, []);

  // 0.2.85 — bam node above PipeMap: TU MO tram → cuon toi → phat vong sang;
  // node "settings" dac biet — open popup Settings tab System
  const goTo = useCallback((id: string) => {
    if (id === "settings") {
      setSettingsTab("system");
      setSettingsOpen(true);
      return;
    }
    setOpen((o) => ({ ...o, [id]: true }));
    requestAnimationFrame(() => {
      const el = document.getElementById(id);
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      setFlash(id);
      window.setTimeout(() => setFlash((f) => (f === id ? null : f)), 1600);
    });
  }, []);

  // seed LLM form from localStorage + engine snapshot
  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        const c = loadAutoConfig();
        setLlmDraftUrl(c.llmUrl || "");
        setLlmDraftModel(c.llmModel || "local");
        setLlmDraftTimeout(c.llmTimeoutSec || 300);
        setLlmDraftFailClosed(c.llmFailClosed === true);
      } catch {
        /* ignore */
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, [data?.engine?.syncedAt]);

  // ── Tu tien hoa (0.2.54) — trang thai vong + lich su quyet dinh ──────────
  const [evo, setEvo] = useState<EvoInfo | null>(null);
  const [evoBusy, setEvoBusy] = useState(false);
  const [evoSetBusy, setEvoSetBusy] = useState<string | null>(null);
  const [evoMsg, setEvoMsg] = useState("");

  useEffect(() => {
    const f = async (): Promise<void> => {
      try {
        const r = await fetch("/api/evolve", { cache: "no-store" });
        if (r.ok) setEvo((await r.json()) as EvoInfo);
      } catch {
        /* giu data old */
      }
    };
    void f();
    const iv = setInterval(() => void f(), 60_000);
    return () => clearInterval(iv);
  }, []);

  const runEvolve = useCallback(async () => {
    setEvoBusy(true);
    try {
      const r = await fetch("/api/evolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run" }),
      });
      if (r.ok) {
        const j = (await r.json()) as { decision: string; note: string };
        setEvoMsg(`${j.decision}: ${j.note.slice(0, 140)}`);
        const g = await fetch("/api/evolve", { cache: "no-store" });
        if (g.ok) setEvo((await g.json()) as EvoInfo);
      } else {
        setEvoMsg(`http-${r.status}`);
      }
    } catch {
      setEvoMsg("error");
    } finally {
      setEvoBusy(false);
    }
  }, []);

  // SET thủ công — áp lại cfg snapshot của 1 event lịch sử evolve (nút SET từng mốc).
  const setEvolveEventUi = useCallback(
    async (h: EvoInfo["history"][number]) => {
      const key = `${h.at}|${h.combo}`;
      if (!window.confirm(t(lang, "ai.evo.set.confirm"))) return;
      setEvoSetBusy(key);
      setEvoMsg("");
      try {
        const r = await fetch("/api/evolve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "set", at: h.at, combo: h.combo, decision: h.decision }),
        });
        const j = (await r.json().catch(() => null)) as { ok?: boolean; combo?: string; note?: string; error?: string } | null;
        if (j?.ok) {
          setEvoMsg(`${t(lang, "ai.evo.set.ok")}: ${j.combo} — ${j.note ?? ""}`.slice(0, 140));
          const g = await fetch("/api/evolve", { cache: "no-store" });
          if (g.ok) setEvo((await g.json()) as EvoInfo);
        } else {
          setEvoMsg(j?.note ?? j?.error ?? `http-${r.status}`);
        }
      } catch {
        setEvoMsg("error");
      } finally {
        setEvoSetBusy(null);
      }
    },
    [lang],
  );

  /** cfg snapshot của 1 event history (cfgAfter ưu tiên, fallback cfgBefore) — null khi không parse được */
  const evoEventCfg = (h: EvoInfo["history"][number]): EvoLabCfg | null => {
    for (const s of [h.cfgAfter, h.cfgBefore]) {
      if (s) {
        try {
          const j = JSON.parse(s) as unknown;
          if (j && typeof j === "object" && typeof (j as EvoLabCfg).slPct === "number") return j as EvoLabCfg;
        } catch {
          /* thử tiếp */
        }
      }
    }
    return null;
  };


  // 0.2.32 — "phan tich nguyen nhan goc": LLM read snapshot thong ke (/api/stats) and only
  // exit diem yeu/mau thuan — same nguon so lieu should not the lech bang /stats
  const [statsDive, setStatsDive] = useState<{ ok: boolean; text: string; detail: string; ms: number } | null>(null);
  const [statsDiveBusy, setStatsDiveBusy] = useState(false);
  // 0.2.36 — lich su cac lan dive DA LUU in DB (DiveReport) — doi chieu theo
  // thoi gian: LLM ket luan gi hom nay, has change y so voi dot before not.
  const [diveHistory, setDiveHistory] = useState<DiveReportRow[] | null>(null);
  const [diveHistoryOpen, setDiveHistoryOpen] = useState(false);

  const loadDiveHistory = useCallback(async () => {
    try {
      const rows = await fetchDiveReports(8);
      setDiveHistory(rows);
    } catch {
      setDiveHistory((prev) => prev ?? []);
    }
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => void loadDiveHistory(), 0);
    return () => window.clearTimeout(id);
  }, [loadDiveHistory]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch("/api/ai-info", { cache: "no-store" });
      if (r.ok) {
        setData((await r.json()) as AiInfo);
        setAt(Date.now());
      }
    } catch {
      // giu data old — trang only read
    } finally {
      setLoading(false);
    }
  }, []);

  const saveLlmSetup = useCallback(async () => {
    setLlmSaveState("saving");
    try {
      const prev = loadAutoConfig();
      const url = llmDraftUrl.trim().replace(/\/+$/, "");
      if (!/^https?:\/\/\S{3,120}$/.test(url)) {
        setLlmSaveState("fail");
        return;
      }
      const next = {
        ...prev,
        llmUrl: url,
        llmModel: (llmDraftModel.trim() || "local").slice(0, 60),
        llmTimeoutSec: Math.max(10, Math.min(600, Math.round(llmDraftTimeout) || 300)),
        llmFailClosed: llmDraftFailClosed,
      };
      saveAutoConfig(next);
      let settings = DEFAULT_SETTINGS;
      let pairs: string[] = [];
      let leverage = 1;
      try {
        const s = localStorage.getItem("utp.settings");
        if (s) settings = { ...DEFAULT_SETTINGS, ...JSON.parse(s) };
        leverage = settings.leverage ?? 1;
        const pr = localStorage.getItem("utp.pairs");
        if (pr) pairs = migratePairsTo(JSON.parse(pr));
      } catch {
        /* keep defaults */
      }
      const res = await fetch("/api/engine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync", cfg: next, settings, pairs, leverage }),
      });
      setLlmSaveState(res.ok ? "ok" : "fail");
      if (res.ok) void load();
    } catch {
      setLlmSaveState("fail");
    }
  }, [llmDraftUrl, llmDraftModel, llmDraftTimeout, llmDraftFailClosed, load]);


  useEffect(() => {
    const initial = window.setTimeout(() => void load(), 0);
    const iv = setInterval(() => void load(), 60_000);
    return () => {
      window.clearTimeout(initial);
      clearInterval(iv);
    };
  }, [load]);

  // ── sync cfg tu TRINH DUYET NAY up backend engine (giong Auto panel) ──────
  // Nguon = localStorage same origin (utp.auto / utp.settings / utp.pairs) —
  // read correct nhu dashboard hydration: settings gop DEFAULT_SETTINGS + ban va
  // gate.v2 (not write localStorage), pairs chay migratePairsTo. Server tu kep
  // gia tri (sanitizeFloors/sanitizeRunTf) should payload tho also an toan.
  const syncNow = useCallback(async () => {
    setSyncState("sending");
    try {
      let settings: EngineSettings = { ...DEFAULT_SETTINGS };
      try {
        const raw = localStorage.getItem("utp.settings");
        if (raw) {
          let parsed = JSON.parse(raw) as Partial<EngineSettings>;
          if (localStorage.getItem("utp.gate.v2") !== "1") parsed = { ...parsed, smaFilter: false };
          settings = { ...DEFAULT_SETTINGS, ...parsed };
        }
      } catch {
        // settings hong → gui default
      }
      let pairs: string[] = [];
      try {
        const raw = localStorage.getItem("utp.pairs");
        const arr = raw ? (JSON.parse(raw) as unknown) : [];
        if (Array.isArray(arr)) {
          pairs = migratePairsTo(arr.filter((x): x is string => typeof x === "string")).slice(0, 200);
        }
      } catch {
        // pairs hong → gui rong (server giu nguyen pairs old)
      }
      const res = await fetch("/api/engine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync", cfg: loadAutoConfig(), settings, pairs, leverage: settings.leverage }),
      });
      setSyncState(res.ok ? "ok" : "fail");
      if (res.ok) void load();
    } catch {
      setSyncState("fail");
    }
  }, [load]);

  // ── duyet thu 1 trade GIA qua correct duong llmReview production ───────────────
  // the LLM pool is inference-only — not has gi to "train"; nut this cho xem
  // model noi gi voi mot setup gia, prompt that and phan hoi tho of no.
  const runLlmTest = useCallback(async () => {
    setLlmTestBusy(true);
    try {
      const r = await fetch("/api/llm/test", { method: "POST", headers: { "Content-Type": "application/json" } });
      if (r.ok) {
        setLlmTest((await r.json()) as LlmTestInfo);
      } else {
        setLlmTest({ ok: false, verdict: null, raw: "", detail: `http-${r.status}`, prompt: "", url: "", model: "", ms: 0 });
      }
    } catch {
      setLlmTest({ ok: false, verdict: null, raw: "", detail: "network", prompt: "", url: "", model: "", ms: 0 });
    } finally {
      setLlmTestBusy(false);
    }
  }, []);

  // ── phan tich nguyen nhan goc: LLM kiem toan toan bo snapshot thong ke ──
  // the LLM pool 7B need 30-120s sinh van ban dai — busy state must ro rang.
  const runStatsDive = useCallback(async () => {
    setStatsDiveBusy(true);
    try {
      const r = await fetch("/api/llm/stats-dive", { method: "POST" });
      const j = (await r.json().catch(() => null)) as { ok?: boolean; text?: string; detail?: string; ms?: number } | null;
      setStatsDive({ ok: !!j?.ok, text: j?.text ?? "", detail: j?.detail ?? `http-${r.status}`, ms: j?.ms ?? 0 });
    } catch {
      setStatsDive({ ok: false, text: "", detail: "network", ms: 0 });
    } finally {
      setStatsDiveBusy(false);
      // POST vua roi already luu 1 DiveReport (nen) — nap lai lich su
      void loadDiveHistory();
    }
  }, [loadDiveHistory]);

  const cfg = data?.engine?.cfg ?? null;
  const winRate = data && data.autoStats.closed > 0 ? (data.autoStats.wins / data.autoStats.closed) * 100 : null;
  const unsynced = data?.engine ? !data.engine.synced : false;

  const engineBusy = /scanning/i.test(data?.engine?.cycle?.status ?? "");
  const llmLastFresh = at > 0 && !!data?.engine?.llmLast && at - data.engine.llmLast.at < 10 * 60_000;

  const aiLoopNodes: PipeNodeDef[] = [
    { id: "ai-data", label: t(lang, "ai.node.data.t"), sub: t(lang, "ai.node.data.sub"), tone: "sky" },
    { id: "ai-data", label: t(lang, "ai.node.train.t"), sub: t(lang, "ai.node.train.sub"), tone: "violet" },
    { id: "ai-rel", label: t(lang, "ai.node.rel.t"), sub: t(lang, "ai.node.rel.sub"), tone: "blue" },
    { id: "ai-engine", label: t(lang, "ai.node.engine.t"), sub: t(lang, "ai.node.engine.sub"), tone: "emerald", active: engineBusy },
    { id: "ai-llm", label: t(lang, "ai.node.llm.t"), sub: t(lang, "ai.node.llm.sub"), tone: "teal", active: llmTestBusy },
    { id: "ai-autopsy", label: t(lang, "ai.node.autopsy.t"), sub: t(lang, "ai.node.autopsy.sub"), tone: "rose" },
    { id: "ai-evo", label: t(lang, "ai.node.evo.t"), sub: t(lang, "ai.node.evo.sub"), tone: "indigo", active: evoBusy },
  ];

  const aiToolNodes: PipeNodeDef[] = [
    { id: "ai-dive", label: t(lang, "ai.node.dive.t"), sub: t(lang, "ai.node.dive.sub"), tone: "fuchsia", active: statsDiveBusy },
    { id: "settings", label: t(lang, "ai.node.settings.t"), sub: t(lang, "ai.node.settings.sub"), tone: "zinc" },
  ];

  /** chip headline gon cho hang tram */
  const chip = (label: string, value: string, cls: string) => (
    <span className={`hidden items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] md:inline-flex ${cls}`}>
      <span className="text-zinc-500">{label}</span>
      <span className="font-semibold">{value}</span>
    </span>
  );

  const allOpen = AI_STAGE_IDS.every((id) => open[id]);

  return (
    <div className="min-h-screen bg-transparent text-zinc-200">
      {/* nav dung chung 5 trang */}
      <AppHeader />
      {/* sticky header — Settings / Refresh / lang luon in tam tay above trang dai */}
      <header className="sticky top-9 z-30 border-b border-zinc-800/60 bg-[#020617]/85 backdrop-blur">
        <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 sm:px-5">
          <Button size="sm" variant="outline" className="h-8 gap-1.5 border-zinc-700 px-2.5 text-xs text-zinc-300 hover:bg-zinc-800" asChild>
            <Link href="/">
              <ArrowLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t(lang, "ai.back")}</span>
            </Link>
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 text-[12px] font-bold text-zinc-100 sm:text-[13px]">
              <BrainCircuit className="h-5 w-5 text-teal-400" />
              {t(lang, "ai.title")}
            </h1>
            <p className="whitespace-normal leading-snug text-[11px] text-zinc-500">{t(lang, "ai.sub")}</p>
            {at > 0 && (
              <p className="whitespace-normal leading-snug text-[10px] text-zinc-600">
                {t(lang, "ai.updated")}: {new Date(at).toLocaleTimeString("en-GB")}
                {data?.build && data.build !== "unknown" ? (
                  <>
                    {" · "}
                    {t(lang, "ai.build")}: <span className="font-mono">{data.build}</span>
                  </>
                ) : null}
              </p>
            )}
          </div>
          <Button
            size="sm"
            className="h-8 gap-1.5 bg-teal-600 px-3 text-xs font-semibold text-white hover:bg-teal-500"
            onClick={() => {
              setSettingsTab("system");
              setSettingsOpen(true);
            }}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            {t(lang, "ai.settings")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 border-zinc-700 px-2.5 text-xs text-zinc-300 hover:bg-zinc-800"
            disabled={loading}
            onClick={() => void load()}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">{t(lang, "ai.refresh")}</span>
          </Button>
        </div>
      </header>

      <div className="grid items-start gap-3 p-3 sm:p-5 lg:grid-cols-[minmax(0,30fr)_minmax(0,51fr)_minmax(0,18fr)]">
        {/* Stage list, circular process flow, and AI loop rail; mobile stacks. */}
        <div className="contents">
          <Card className="order-2 min-w-0 border-zinc-800 bg-zinc-900/60 lg:col-start-2 lg:row-start-1 lg:order-none lg:h-[calc(100dvh-180px)]">
            <CardContent className="min-w-0 py-3">
              <PipeMap nodes={aiLoopNodes} onNodeClick={goTo} hint={t(lang, "flow.hint")} />
            </CardContent>
          </Card>
          <Card className="order-3 min-w-0 border-zinc-800 bg-zinc-900/60 lg:col-start-3 lg:row-start-1 lg:order-none lg:h-[calc(100dvh-180px)]">
            <CardContent className="py-3">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-zinc-500">
                <BrainCircuit className="h-3.5 w-3.5 text-teal-400" />
                AI loop
              </p>
              {data?.engine?.cycle?.status ? (
                <p
                  className="mt-2 truncate rounded-md border border-emerald-900/50 bg-emerald-950/30 px-2 py-1 font-mono text-[10px] text-emerald-300"
                  title={data.engine.cycle.status}
                >
                  {data.engine.cycle.status}
                </p>
              ) : null}
              <ul className="mt-2 space-y-1">
                {aiLoopNodes.map((nd, i) => {
                  const col = RAIL_TONE[nd.tone];
                  return (
                    <li key={`${nd.id}-rail-${i}`}>
                      <button
                        type="button"
                        onClick={() => goTo(nd.id)}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-zinc-800/60 ${
                          nd.active ? "bg-zinc-800/80" : ""
                        }`}
                      >
                        <span
                          aria-hidden
                          className={`h-2 w-2 shrink-0 rounded-full ${nd.active ? "animate-pulse" : ""} ${nd.dim ? "opacity-40" : ""}`}
                          style={{ background: col, boxShadow: nd.active ? `0 0 8px ${col}` : undefined }}
                        />
                        <span className="min-w-0 flex-1">
                          <span
                            className={`block truncate text-[10px] font-semibold leading-tight ${
                              nd.active ? "text-zinc-100" : "text-zinc-300"
                            }`}
                          >
                            {nd.label}
                          </span>
                          <span className="block truncate text-[10px] leading-tight text-zinc-500">{nd.sub}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-3 text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-600">Tools</p>
              <ul className="mt-1 space-y-1">
                {aiToolNodes.map((nd, i) => {
                  const col = RAIL_TONE[nd.tone];
                  return (
                    <li key={`${nd.id}-tool-${i}`}>
                      <button
                        type="button"
                        onClick={() => goTo(nd.id)}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-zinc-800/60 ${
                          nd.active ? "bg-zinc-800/80" : ""
                        }`}
                      >
                        <span
                          aria-hidden
                          className={`h-2 w-2 shrink-0 rounded-full ${nd.active ? "animate-pulse" : ""} ${nd.dim ? "opacity-40" : ""}`}
                          style={{ background: col, boxShadow: nd.active ? `0 0 8px ${col}` : undefined }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className={`block truncate text-[10px] font-semibold leading-tight ${nd.active ? "text-zinc-100" : "text-zinc-300"}`}>
                            {nd.label}
                          </span>
                          <span className="block truncate text-[10px] leading-tight text-zinc-500">{nd.sub}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>
        </div>

        <section className="order-1 min-w-0 space-y-2 lg:col-start-1 lg:row-start-1 lg:order-none lg:h-[calc(100dvh-180px)] lg:overflow-y-auto rail-scroll">
          <div className="sticky top-0 z-10 flex items-center justify-end bg-[#020617]/90 py-1 backdrop-blur">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 gap-1 px-2 text-[11px] text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
              onClick={() => {
                const next: Record<string, boolean> = {};
                if (!allOpen) for (const id of AI_STAGE_IDS) next[id] = true;
                setOpen(next);
              }}
            >
              {allOpen ? t(lang, "ui.collapseAll") : t(lang, "ui.expandAll")}
            </Button>
          </div>

          {/* ── Tram 1+2 · Du lieu already hoc (runs + champions) ── */}
          <Stage
            id="ai-data"
            tone="sky"
            title={`${t(lang, "ai.data.title")} · ${t(lang, "ai.champ.title")}`}
            note={t(lang, "ai.chB.note")}
            active={loading}
            open={!!open["ai-data"]}
            flashing={flash === "ai-data"}
            onToggle={() => toggleStage("ai-data")}
            aside={
              data
                ? [
                    chip(t(lang, "ai.node.data.t"), String(data.runs.length), "bg-sky-950/70 text-sky-300"),
                    winRate !== null ? chip("WR", `${winRate.toFixed(2)}%`, "bg-emerald-950/70 text-emerald-300") : null,
                  ]
                : null
            }
          >
            <div className="grid gap-3 xl:grid-cols-2">
              {/* already hoc bao nhieu du lieu */}
              <div className="space-y-2">
                {data && data.autoStats.closed > 0 && (
                  <p className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-2.5 font-mono text-[11px] text-teal-300">
                    {t(lang, "ai.data.lessons", {
                      closed: String(data.autoStats.closed),
                      w: String(data.autoStats.lessonWeight),
                      n: String(data.autoStats.lessonSamples),
                      wins: String(data.autoStats.wins),
                    })}
                    {winRate !== null ? ` · WR ${winRate.toFixed(2)}%` : ""}
                  </p>
                )}
                {!data || data.runs.length === 0 ? (
                  <p className="text-[11px] text-zinc-600">
                    {data?.db?.runsError ? t(lang, "ai.db.error") : t(lang, "ai.data.empty")}
                  </p>
                ) : (
                  <div className="rail-scroll max-h-80 space-y-1 overflow-y-auto pr-0.5">
                    {data.runs.slice(0, 80).map((r) => (
                      <div key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-md border border-zinc-800/80 bg-zinc-950/40 px-2 py-1.5 text-[11px]">
                        <Badge variant="outline" className={`shrink-0 px-1.5 text-[9px] uppercase ${r.kind === "finetune" ? "border-teal-800 bg-teal-950/40 text-teal-300" : "border-zinc-700 bg-zinc-900 text-zinc-400"}`}>
                          {r.kind}
                        </Badge>
                        <span className="shrink-0 font-mono font-bold text-zinc-200">#{r.symbol}</span>
                        <span className="shrink-0 font-mono text-zinc-500">{r.interval}</span>
                        <span className="shrink-0 font-mono text-zinc-400">{r.samples}/{r.valSamples}</span>
                        <span className={`shrink-0 font-mono ${r.acc >= 55 ? "text-emerald-400" : "text-zinc-300"}`}>{r.acc.toFixed(2)}%</span>
                        <span className="shrink-0 font-mono text-zinc-500">AUC {r.auc.toFixed(2)}</span>
                        <span className="hidden shrink-0 font-mono text-zinc-600 sm:inline">L {r.logloss.toFixed(2)}</span>
                        <span className="ml-auto max-w-full shrink-0 whitespace-normal leading-snug font-mono text-[10px] text-zinc-500" title={hyper(r.params)}>{hyper(r.params)}</span>
                        <span className="shrink-0 font-mono text-[10px] text-zinc-600">
                          {new Date(r.createdAt).toLocaleTimeString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* champion each combo */}
              {data && data.champions.length > 0 && (
                <div className="space-y-1.5">
                  {data.champions.slice(0, champAll ? undefined : 10).map((c) => (
                    <div key={`${c.symbol}-${c.interval}`} className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-amber-800/40 bg-amber-950/10 px-2 py-1.5 text-[11px]">
                      <Crown className="h-3 w-3 shrink-0 text-amber-400" />
                      <span className="shrink-0 font-mono font-bold text-zinc-200">#{c.symbol}</span>
                      <span className="shrink-0 font-mono text-zinc-500">{c.interval}</span>
                      <span className={`shrink-0 font-mono ${c.acc >= 55 ? "text-emerald-400" : "text-zinc-300"}`}>{c.acc.toFixed(2)}%</span>
                      <span className="shrink-0 font-mono text-zinc-500">AUC {c.auc.toFixed(2)}</span>
                      {/* max-w-full + whitespace-normal leading-snug — hyper(params) ~300px tung day row
                          champion tran ngang mobile (390px); du xem in title */}
                      <span className="ml-auto max-w-full shrink-0 whitespace-normal leading-snug font-mono text-[10px] text-zinc-500" title={hyper(c.params)}>{hyper(c.params)}</span>
                    </div>
                  ))}
                  {data.champions.length > 10 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 w-full gap-1 text-[11px] text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
                      onClick={() => setChampAll((v) => !v)}
                    >
                      {champAll ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      {champAll ? t(lang, "ai.champ.less") : t(lang, "ai.champ.more", { n: data.champions.length })}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </Stage>

          {/* ── Tram 3 · Do tin cay prob above du lieu THAT ── */}
          <Stage
            id="ai-rel"
            tone="blue"
            title={t(lang, "ai.reliab.title")}
            note={t(lang, "ai.chB.note")}
            active={loading}
            open={!!open["ai-rel"]}
            flashing={flash === "ai-rel"}
            onToggle={() => toggleStage("ai-rel")}
            aside={data?.reliability ? chip("n", String(data.reliability.trades.n), "bg-blue-950/70 text-blue-300") : null}
          >
            <div className="space-y-3">
              <p className="text-[11px] text-zinc-500">{t(lang, "ai.reliab.sub")}</p>
              <div className="grid gap-3 md:grid-cols-2">
                {([
                  [t(lang, "ai.reliab.trades"), data?.reliability?.trades],
                  [t(lang, "ai.reliab.phe"), data?.reliability?.phe],
                ] as const).map(([name, table], idx) => (
                  <div key={name} className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-3">
                    <p className="flex items-center justify-between text-xs font-bold text-zinc-200">
                      <span>{name}</span>
                      <span className="font-mono text-[10px] font-normal text-zinc-500">n = {table?.n ?? 0}</span>
                    </p>
                    {data?.reliability && (idx === 0 ? data.reliability.errors.trades : data.reliability.errors.phe) ? (
                      <p className="mt-2 text-[11px] text-rose-400">{t(lang, "ai.db.error")}</p>
                    ) : !table || table.n === 0 ? (
                      <p className="mt-2 text-[11px] text-zinc-600">{t(lang, "ai.reliab.empty")}</p>
                    ) : (
                      <table className="mt-2 w-full text-[11px]">
                        <thead>
                          <tr className="text-zinc-500">
                            <th className="text-left font-normal">{t(lang, "ai.reliab.bucket")}</th>
                            <th className="text-right font-normal">{t(lang, "ai.reliab.n")}</th>
                            <th className="text-right font-normal">{t(lang, "ai.reliab.wr")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {table.buckets.map((b) => (
                            <tr key={b.label} className="border-t border-zinc-800/60">
                              <td className="py-0.5 font-mono text-zinc-300">{b.label}</td>
                              <td className="py-0.5 text-right font-mono text-zinc-500">{b.n}</td>
                              <td className={`py-0.5 text-right font-mono font-bold ${b.wr >= 50 ? "text-emerald-400" : b.wr >= 0 ? "text-rose-400" : "text-zinc-600"}`}>
                                {b.wr >= 0 ? `${b.wr.toFixed(2)}%` : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                ))}
              </div>
              <p className="text-[10px] leading-relaxed text-zinc-600">{t(lang, "ai.reliab.note")}</p>
            </div>
          </Stage>

          {/* ── Tram 4 · Engine current hanh ── */}
          <Stage
            id="ai-engine"
            tone="emerald"
            title={t(lang, "ai.engine.title")}
            note={t(lang, "ai.chA.note")}
            active={engineBusy}
            open={!!open["ai-engine"]}
            flashing={flash === "ai-engine"}
            onToggle={() => toggleStage("ai-engine")}
            aside={
              data?.engine?.cycle?.status
                ? chip(t(lang, "ai.engine.status"), data.engine.cycle.status, "bg-emerald-950/70 text-emerald-300")
                : null
            }
          >
            <div className="space-y-2">
              {data?.engine && unsynced && (
                <div className="rounded-lg border border-amber-800/60 bg-amber-950/20 p-2.5 text-[11px] leading-relaxed text-amber-200/90">
                  <p className="flex items-start gap-1.5 font-bold text-amber-300">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {t(lang, "ai.engine.idle")}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      className="h-7 gap-1.5 bg-amber-400 px-2.5 text-[11px] font-bold text-zinc-950 hover:bg-amber-300"
                      disabled={syncState === "sending"}
                      onClick={() => void syncNow()}
                    >
                      <UploadCloud className={`h-3.5 w-3.5 ${syncState === "sending" ? "animate-pulse" : ""}`} />
                      {syncState === "sending" ? t(lang, "ai.engine.syncing") : t(lang, "ai.engine.syncbtn")}
                    </Button>
                    <span className="text-[10px] text-amber-200/70">
                      {syncState === "ok" ? t(lang, "ai.engine.syncok") : syncState === "fail" ? t(lang, "ai.engine.syncfail") : ""}
                    </span>
                  </div>
                </div>
              )}
              {!cfg || !data?.engine ? (
                <p className="text-[11px] text-zinc-600">{t(lang, "ai.engine.notsynced")}</p>
              ) : (
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-3">
                  {[
                    ["minScore", cfg.minScore],
                    ["minAuc", cfg.minAuc],
                    ["minAcc", `${cfg.minAcc}%`],
                    ["leverage", `×${data.engine.leverage}`],
                    ["stakePct", `${cfg.riskPct}%`],
                    ["dcaMax", cfg.dcaMax],
                    ["cooldownMin", `${cfg.cooldownMin}m`],
                    ["runTf", cfg.runTf?.join(" ") || "—"],
                    ["whaleFilter", cfg.whaleFilter ? "ON" : "OFF"],
                    ["broadcast", cfg.broadcast ? "ON" : "OFF"],
                    [t(lang, "ai.workers"), `${data.engine.workers.pool}${data.engine.workers.bundled ? "" : " (inline)"}`],
                    ["telegram", data.engine.telegram ? "ON" : "OFF"],
                    ["pairs", data.engine.pairs],
                  ].map(([k, v]) => (
                    <div key={String(k)} className="flex items-center justify-between gap-2 border-b border-zinc-800/60 py-0.5">
                      <span className="shrink-0 whitespace-normal leading-snug text-zinc-500">{k}</span>
                      {/* min-w-0 + break-words — gia tri dai (runTf "5m 15m … 1w")
                          tung tran mep must above mobile 390px */}
                      <span className="min-w-0 break-words text-right font-mono font-bold text-zinc-200">{String(v)}</span>
                    </div>
                  ))}
                </div>
              )}
              {data?.engine && (
                <p className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-2.5 text-[11px]">
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    <span className="flex items-center gap-1 text-zinc-500">
                      <Activity className="h-3 w-3" />
                      {t(lang, "ai.engine.status")}: <span className="font-mono text-zinc-300">{data.engine.cycle?.status || "—"}</span>
                    </span>
                    {data.engine.syncedAt ? (
                      <span className="text-zinc-500">
                        {t(lang, "ai.engine.syncedAt")}: <span className="font-mono text-zinc-300">{new Date(data.engine.syncedAt).toLocaleString("en-GB")}</span>
                      </span>
                    ) : null}
                  </span>
                </p>
              )}
              <p className="mt-1 text-[10px] text-zinc-600">{data?.engine?.synced ? t(lang, "ai.engine.synced") : t(lang, "ai.engine.notsynced")}</p>
            </div>
          </Stage>

          {/* ── Tram 5 · LLM Risk Officer ── */}
          <Stage
            id="ai-llm"
            tone="teal"
            title={t(lang, "ai.llm.title")}
            note={t(lang, "ai.chA.note")}
            active={llmTestBusy || statsDiveBusy || llmLastFresh}
            open={!!open["ai-llm"]}
            flashing={flash === "ai-llm"}
            onToggle={() => toggleStage("ai-llm")}
            aside={
              data ? (
                <Badge variant="outline" className={data.llm.ping.ok ? "border-emerald-700 bg-emerald-950/40 text-emerald-300" : "border-rose-700 bg-rose-950/40 text-rose-300"}>
                  {data.llm.ping.ok ? t(lang, "ai.llm.ok") : t(lang, "ai.llm.down")}
                  {" · "}{data.llm.ping.ms}ms
                </Badge>
              ) : null
            }
          >
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                {!data?.llm.ping.ok && data && (
                  <Badge variant="outline" className="border-amber-700 bg-amber-950/40 text-amber-300">
                    {data.llm.failClosed ? t(lang, "ai.llm.failclosed") : t(lang, "ai.llm.failopen")}
                  </Badge>
                )}
                <Badge variant="outline" className="border-zinc-700 bg-zinc-950/40 text-zinc-400">
                  {llmScope(data?.llm.url ?? "")}
                </Badge>
                {data?.llm.urlSource && (
                  <Badge variant="outline" className="border-zinc-800 bg-zinc-950/40 text-zinc-500">
                    {data.llm.urlSource}
                  </Badge>
                )}
                {cfg?.llmModel && <span className="font-mono text-zinc-500">· {cfg.llmModel}</span>}
              </div>

              {data?.engine?.llmLast ? (
                <p className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-2.5 text-[11px]">
                  {/* 0.2.53 — llmLast is persist live qua restart: not has moc thoi
                      gian then ban write old 1 ngay before still dung im nhu the vua xay exit */}
                  <span className="flex flex-wrap items-center gap-x-2">
                    <span className="font-bold text-zinc-200">{t(lang, "ai.llm.last")}</span>
                    <span className="ml-auto font-mono text-[10px] text-zinc-500">
                      {new Date(data.engine.llmLast.at).toLocaleString("en-GB", {
                        day: "2-digit",
                        month: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </span>
                  <span className="mt-0.5 block font-mono text-zinc-300">
                    #{data.engine.llmLast.symbol} {data.engine.llmLast.interval} {data.engine.llmLast.side} →{" "}
                    <span className={verdictCls(data.engine.llmLast.verdict)}>{data.engine.llmLast.verdict}</span>{" "}
                    ({fmtMs(data.engine.llmLast.ms)})
                  </span>
                  <span className="mt-0.5 block whitespace-normal leading-snug text-zinc-500">{data.engine.llmLast.reason}</span>
                </p>
              ) : (
                <p className="text-[11px] text-zinc-600">{t(lang, "ai.llm.none")}</p>
              )}
              {/* duyet thu 1 trade gia — test ket noi + xem prompt/phan hoi tho;
                  chinh connection (URL/model/timeout) open popup Settings tab LLM */}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1.5 border-zinc-700 px-2.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
                  disabled={llmTestBusy}
                  onClick={() => void runLlmTest()}
                >
                  {llmTestBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FlaskConical className="h-3.5 w-3.5 text-teal-400" />}
                  {t(lang, "ai.llm.test")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1.5 border-zinc-700 px-2.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
                  onClick={() => {
                    setSettingsTab("llm");
                    setSettingsOpen(true);
                  }}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 text-teal-400" />
                  {t(lang, "ai.llm.setup")}
                </Button>
                <span className="text-[10px] text-zinc-600">
                  {llmTestBusy ? t(lang, "ai.llm.test.busy") : t(lang, "ai.llm.test.hint")}
                </span>
              </div>
              {llmTest && (
                <div className="rail-scroll space-y-1.5 rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5 font-mono text-[10px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant="outline"
                      className={
                        llmTest.verdict?.verdict === "go"
                          ? "border-emerald-700 bg-emerald-950/40 text-emerald-300"
                          : llmTest.verdict?.verdict === "skip"
                            ? "border-rose-700 bg-rose-950/40 text-rose-300"
                            : "border-amber-700 bg-amber-950/40 text-amber-300"
                      }
                    >
                      {llmTest.verdict
                        ? `${llmTest.verdict.verdict} · ${Math.round(llmTest.verdict.confidence * 100)}%`
                        : t(lang, "ai.llm.test.fail")}
                    </Badge>
                    <span className="text-zinc-400">{llmScope(llmTest.url)}</span>
                    {llmTest.model && <span className="text-zinc-600">· {llmTest.model}</span>}
                    <span className="ml-auto text-zinc-500">{llmTest.ms}ms</span>
                    {llmTest.detail !== "ok" && <span className="text-amber-400">{llmTest.detail}</span>}
                  </div>
                  {llmTest.setupSource && <p className="text-zinc-500">{llmTest.setupSource}</p>}
                  {llmTest.detail === "http-404" && !llmTest.prompt && (
                    <p className="text-amber-400">{t(lang, "ai.llm.test.h404")}</p>
                  )}
                  {llmTest.detail === "http-404" && !!llmTest.prompt && (
                    <p className="text-amber-400">{t(lang, "ai.llm.test.h404llm")}</p>
                  )}
                  {llmTest.detail.startsWith("http-") && llmTest.bodySnippet && (
                    <p className="text-zinc-500">↳ {llmTest.bodySnippet}</p>
                  )}
                  {llmTest.verdict?.reasons.map((rs, i) => (
                    <p key={i} className="text-zinc-300">
                      • {rs}
                    </p>
                  ))}
                  {llmTest.prompt && (
                    <div>
                      <p className="text-zinc-600">{t(lang, "ai.llm.test.prompt")}</p>
                      <pre className="mt-0.5 max-h-28 overflow-y-auto whitespace-pre-wrap text-zinc-400">{llmTest.prompt}</pre>
                    </div>
                  )}
                  <div>
                    <p className="text-zinc-600">{t(lang, "ai.llm.test.raw")}</p>
                    <pre className="mt-0.5 max-h-28 overflow-y-auto whitespace-pre-wrap text-zinc-300">{llmTest.raw || "—"}</pre>
                  </div>
                </div>
              )}
            </div>
          </Stage>

          {/* ── Tram 6 · Giai phau trade ── */}
          <Stage
            id="ai-autopsy"
            tone="rose"
            title={t(lang, "ai.autopsy.title")}
            note={t(lang, "ai.chC.note")}
            open={!!open["ai-autopsy"]}
            flashing={flash === "ai-autopsy"}
            onToggle={() => toggleStage("ai-autopsy")}
            aside={data?.autopsies ? chip("n", String(data.autopsies.n), "bg-rose-950/70 text-rose-300") : null}
          >
            <div className="space-y-2">
              <p className="text-[11px] text-zinc-500">{t(lang, "ai.autopsy.sub")}</p>
              {data?.autopsies && data.autopsies.n > 0 ? (
                <>
                  <p className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-2.5 font-mono text-[11px] text-teal-300">
                    {t(lang, "ai.autopsy.count", {
                      n: String(data.autopsies.n),
                      win: String(data.autopsies.recent.filter((a) => (a.pnlPct ?? 0) > 0).length),
                      loss: String(data.autopsies.recent.filter((a) => (a.pnlPct ?? 0) <= 0).length),
                    })}
                  </p>
                  <div className="rail-scroll max-h-96 space-y-1.5 overflow-y-auto pr-0.5">
                    {data.autopsies.recent.map((a, i) => (
                      <div key={`${a.symbol}-${a.exitTime ?? i}-${i}`} className="rounded-md border border-zinc-800/80 bg-zinc-950/40 px-2.5 py-2 text-[11px]">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <Badge variant="outline" className={`shrink-0 px-1.5 text-[9px] uppercase ${(a.pnlPct ?? 0) > 0 ? "border-emerald-800 bg-emerald-950/40 text-emerald-300" : "border-rose-800 bg-rose-950/40 text-rose-300"}`}>
                            {(a.pnlPct ?? 0) > 0 ? "win" : "loss"}
                          </Badge>
                          <span className="shrink-0 font-mono font-bold text-zinc-200">#{a.symbol}</span>
                          <span className="shrink-0 font-mono text-zinc-500">{a.interval}</span>
                          <span className={`shrink-0 font-mono ${a.side === "LONG" ? "text-emerald-400" : "text-rose-400"}`}>{a.side}</span>
                          <span className={`shrink-0 font-mono font-bold ${(a.pnlPct ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                            {(a.pnlPct ?? 0) >= 0 ? "+" : ""}{(a.pnlPct ?? 0).toFixed(2)}%
                          </span>
                          {a.ev?.rMultiple != null && (
                            <span className="shrink-0 font-mono text-zinc-500">R {a.ev.rMultiple >= 0 ? "+" : ""}{a.ev.rMultiple.toFixed(2)}x</span>
                          )}
                          <span className="shrink-0 rounded border border-teal-800/60 bg-teal-950/30 px-1.5 py-0.5 font-mono text-[9px] text-teal-300">{a.tag || "—"}</span>
                          <span className="ml-auto shrink-0 font-mono text-[10px] text-zinc-600">
                            {a.exitTime ? new Date(a.exitTime).toLocaleTimeString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""}
                          </span>
                        </div>
                        {a.why.length > 0 && (
                          <ul className="mt-1 space-y-0.5 text-zinc-400">
                            {a.why.map((w, j) => (
                              <li key={j} className="leading-relaxed">• {w}</li>
                            ))}
                          </ul>
                        )}
                        <p className="mt-1 leading-relaxed text-amber-200/90">
                          💡 {t(lang, "ai.autopsy.lesson")}: {a.lesson}
                        </p>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <p className="text-[11px] text-zinc-600">
                  {data?.autopsies?.error ? t(lang, "ai.db.error") : t(lang, "ai.autopsy.empty")}
                </p>
              )}
            </div>
          </Stage>

          {/* ── Station 7 · Self-Evolution ── */}
          <Stage
            id="ai-evo"
            tone="indigo"
            title={t(lang, "ai.evo.title")}
            note={t(lang, "ai.chC.note")}
            active={evoBusy || !!evo?.active}
            open={!!open["ai-evo"]}
            flashing={flash === "ai-evo"}
            onToggle={() => toggleStage("ai-evo")}
            aside={
              evo?.active ? (
                <Badge variant="outline" className="border-emerald-800 bg-emerald-950/40 text-emerald-300">{evo.active.name}</Badge>
              ) : evo && !evo.on ? (
                <Badge variant="outline" className="border-amber-700 bg-amber-950/40 text-amber-300">{t(lang, "ai.evo.off")}</Badge>
              ) : null
            }
          >
            <div className="space-y-2">
              <p className="text-[11px] leading-relaxed text-zinc-500">{t(lang, "ai.evo.sub")}</p>
              {evo?.active && (
                <p className="rounded-lg border border-emerald-900/50 bg-emerald-950/20 p-2.5 text-[11px]">
                  <span className="font-bold text-emerald-300">
                    {t(lang, "ai.evo.active")}: {evo.active.name}
                  </span>
                  <span className="mt-0.5 block font-mono text-[10px] text-zinc-400">
                    {evo.active.combo} · {evoCfg(evo.active.cfgAfter)}
                    {evo.active.metrics?.best ? ` · exp ${evo.active.metrics.best.expectancy.toFixed(2)}%/trade` : ""}
                  </span>
                  {evo.watch && (
                    <span className="mt-0.5 block text-zinc-500">⏳ {t(lang, "ai.evo.watch", { n: evo.watch.n, need: evo.watch.need })}</span>
                  )}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1.5 border-zinc-700 px-2.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
                  disabled={evoBusy}
                  onClick={() => void runEvolve()}
                >
                  {evoBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Dna className="h-3.5 w-3.5 text-emerald-400" />}
                  {evoBusy ? t(lang, "ai.evo.running") : t(lang, "ai.evo.run")}
                </Button>
                {evoMsg && <span className="text-[10px] text-zinc-500">{evoMsg}</span>}
              </div>
              {evo && evo.history.length > 0 ? (
                <div className="rail-scroll max-h-60 space-y-1 overflow-y-auto pr-0.5">
                  {evo.history.slice(0, 10).map((h, i) => {
                    const setKey = `${h.at}|${h.combo}`;
                    const evCfg = evoEventCfg(h);
                    return (
                    <div key={`${h.at}-${i}`} className="rounded-md border border-zinc-800/80 bg-zinc-950/40 px-2 py-1.5 text-[10px]">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className={`px-1.5 text-[9px] uppercase ${evoBadge(h.decision)}`}>
                          {h.decision}
                        </Badge>
                        <span className="shrink-0 font-mono text-zinc-600">
                          {new Date(h.at).toLocaleString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                        </span>
                        <span className="shrink-0 font-mono text-zinc-500">{h.combo}</span>
                        {h.name && <span className="whitespace-normal leading-snug text-zinc-300">{h.name}</span>}
                        {evCfg && (
                          <button
                            disabled={evoSetBusy !== null}
                            title={evoCfg(evCfg)}
                            onClick={() => void setEvolveEventUi(h)}
                            className="ml-auto shrink-0 rounded border border-indigo-500/50 bg-indigo-500/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-indigo-300 hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {evoSetBusy === setKey ? "…" : t(lang, "ai.evo.set")}
                          </button>
                        )}
                      </span>
                      {h.detail && (
                        <span className="mt-0.5 block whitespace-normal leading-snug text-zinc-500" title={h.detail}>
                          {h.detail}
                        </span>
                      )}
                      {evCfg && <span className="mt-0.5 block font-mono text-[9px] text-zinc-600">{evoCfg(evCfg)}</span>}
                    </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-[11px] text-zinc-600">{t(lang, "ai.evo.none")}</p>
              )}
            </div>
          </Stage>

          {/* ── Tram 8 · Root cause analysis (LLM) ── */}
          <Stage
            id="ai-dive"
            tone="fuchsia"
            title={t(lang, "ai.dive.title")}
            note={t(lang, "ai.chD.note")}
            active={statsDiveBusy}
            open={!!open["ai-dive"]}
            flashing={flash === "ai-dive"}
            onToggle={() => toggleStage("ai-dive")}
            aside={diveHistory && diveHistory.length > 0 ? chip("runs", String(diveHistory.length), "bg-fuchsia-950/70 text-fuchsia-300") : null}
          >
            <div className="space-y-2">
              <p className="text-[11px] leading-relaxed text-zinc-400">{t(lang, "ai.dive.hint")}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1.5 border-zinc-700 px-2.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
                  disabled={statsDiveBusy}
                  onClick={() => void runStatsDive()}
                >
                  {statsDiveBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ScrollText className="h-3.5 w-3.5 text-teal-400" />}
                  {t(lang, "ai.dive.run")}
                </Button>
                <Link href="/stats" className="text-[10px] text-zinc-500 underline decoration-dotted hover:text-zinc-300">
                  {t(lang, "ai.dive.statsLink")}
                </Link>
                <span className="text-[10px] text-zinc-600">{statsDiveBusy ? t(lang, "ai.dive.busy") : t(lang, "ai.dive.hint2")}</span>
              </div>
              {statsDive && (
                <div className="rail-scroll space-y-1.5 rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5 text-[11px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant="outline"
                      className={statsDive.ok ? "border-emerald-700 bg-emerald-950/40 text-emerald-300" : "border-amber-700 bg-amber-950/40 text-amber-300"}
                    >
                      {statsDive.ok ? t(lang, "ai.dive.ok") : t(lang, "ai.dive.fail")}
                    </Badge>
                    <span className="ml-auto font-mono text-zinc-500">{statsDive.ms}ms</span>
                    {!statsDive.ok && <span className="text-amber-400">{statsDive.detail}</span>}
                  </div>
                  <pre className="max-h-96 overflow-y-auto whitespace-pre-wrap text-zinc-300">{statsDive.ok ? statsDive.text : "—"}</pre>
                </div>
              )}

              {/* 0.2.36 — lich su cac lan dive already luu in DB */}
              <div className="border-t border-zinc-800 pt-2">
                {diveHistory != null && diveHistory.length > 0 ? (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 gap-1.5 px-1.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                      onClick={() => setDiveHistoryOpen((o) => !o)}
                    >
                      <History className="h-3 w-3" />
                      {diveHistoryOpen ? t(lang, "ai.dive.history.hide") : t(lang, "ai.dive.history.show", { n: diveHistory.length })}
                      {diveHistoryOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                    </Button>
                    {diveHistoryOpen && (
                      <div className="rail-scroll mt-1.5 max-h-96 space-y-2 overflow-y-auto">
                        {diveHistory.map((rep) => (
                          <details key={rep.id} className="group rounded-lg border border-zinc-800 bg-zinc-950/60 p-2">
                            <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 text-[11px]">
                              <Badge
                                variant="outline"
                                className={rep.ok ? "border-emerald-800 text-emerald-400" : "border-amber-800 text-amber-400"}
                              >
                                {rep.ok ? t(lang, "ai.dive.ok") : t(lang, "ai.dive.history.fail")}
                              </Badge>
                              <span className="font-mono text-zinc-500">{rep.ms}ms</span>
                              <span className="text-zinc-600">{rep.model}</span>
                              <span className="ml-auto text-zinc-500">
                                {new Date(rep.createdAt).toLocaleString("en-US")}
                              </span>
                            </summary>
                            <pre className="mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap border-t border-zinc-800 pt-2 text-[11px] text-zinc-300">
                              {rep.ok ? rep.text : rep.detail || "—"}
                            </pre>
                          </details>
                        ))}
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-[10px] leading-relaxed text-zinc-600">{t(lang, "ai.dive.history.empty")}</p>
                )}
              </div>
            </div>
          </Stage>

          {/* ── Tram 9 · About: 2 lop AI + cach read Prob (not has node above
              so do — accordion cuoi trang) ── */}
          <Stage
            id="ai-about"
            tone="teal"
            title={t(lang, "ai.about.title")}
            open={!!open["ai-about"]}
            flashing={flash === "ai-about"}
            onToggle={() => toggleStage("ai-about")}
          >
            <div className="space-y-3">
              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded-lg border border-teal-800/60 bg-teal-950/20 p-3">
                  <p className="text-xs font-bold text-teal-300">{t(lang, "ai.layers.xgb.t")}</p>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">{t(lang, "ai.layers.xgb.d")}</p>
                </div>
                <div className="rounded-lg border border-amber-800/60 bg-amber-950/20 p-3">
                  <p className="text-xs font-bold text-amber-300">{t(lang, "ai.layers.llm.t")}</p>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">{t(lang, "ai.layers.llm.d")}</p>
                </div>
                <div className="md:col-span-2 rounded-lg border border-zinc-800 bg-zinc-950/40 p-3">
                  <p className="text-xs font-bold text-zinc-200">❓ {t(lang, "ai.finetune.q")}</p>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">{t(lang, "ai.finetune.a")}</p>
                </div>
              </div>
              <div className="space-y-2">
                <p className="text-[11px] leading-relaxed text-zinc-400">{t(lang, "ai.prob.d")}</p>
                <p className="rounded-lg border border-amber-800/60 bg-amber-950/20 p-2.5 text-[11px] leading-relaxed text-amber-200/90">{t(lang, "ai.prob.warn")}</p>
              </div>
            </div>
          </Stage>
        </section>
      </div>

      {/* ── Settings popup (0.2.76) — moi thu chinh is live o here, not con
          trai dai in trang. Tab System = params-override (ParamsEditor);
          tab LLM = connection Risk Officer. Radix unmount content when close →
          ParamsEditor not fetch/poll nen when popup tat. */}
      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent className="flex max-h-[88dvh] flex-col gap-3 border-zinc-800 bg-zinc-900 p-4 text-zinc-100 sm:max-w-3xl sm:p-5">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-1.5 text-[12px]">
              <SlidersHorizontal className="h-4 w-4 text-teal-400" />
              {t(lang, "ai.settings")}
            </DialogTitle>
            <DialogDescription className="text-[11px] leading-relaxed text-zinc-500">
              {t(lang, "ai.settings.note")}
            </DialogDescription>
          </DialogHeader>
          <Tabs value={settingsTab} onValueChange={(v) => setSettingsTab(v as "system" | "llm")}>
            <TabsList className="h-8 w-full justify-start gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
              <TabsTrigger
                value="system"
                className="h-6 flex-none gap-1.5 rounded-md px-3 text-[11px] text-zinc-400 data-[state=active]:bg-zinc-800 data-[state=active]:text-zinc-100"
              >
                <SlidersHorizontal className="h-3 w-3" />
                {t(lang, "ai.knobs.title")}
              </TabsTrigger>
              <TabsTrigger
                value="llm"
                className="h-6 flex-none gap-1.5 rounded-md px-3 text-[11px] text-zinc-400 data-[state=active]:bg-zinc-800 data-[state=active]:text-zinc-100"
              >
                <ShieldCheck className="h-3 w-3" />
                {t(lang, "ai.settings.tabLlm")}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="system" className="rail-scroll max-h-[62dvh] overflow-y-auto pt-2">
              <p className="mb-2 text-[10px] leading-relaxed text-zinc-600">{t(lang, "ai.knobs.sub")}</p>
              <ParamsEditor lang={lang} />
            </TabsContent>
            <TabsContent value="llm" className="rail-scroll max-h-[62dvh] overflow-y-auto pt-2">
              <div className="space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="block space-y-1 sm:col-span-2">
                    <span className="flex items-center justify-between text-[10px] uppercase tracking-wide text-zinc-500">
                      <span>{t(lang, "ai.llm.url")}</span>
                      <span className="font-mono normal-case text-zinc-600">{llmScope(llmDraftUrl)}</span>
                    </span>
                    <input
                      type="password"
                      autoComplete="off"
                      value={llmDraftUrl}
                      onChange={(e) => setLlmDraftUrl(e.target.value)}
                      placeholder="http://127.0.0.1:8080"
                      className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-600"
                    />
                    <span className="text-[10px] text-zinc-600">{t(lang, "ai.llm.urlHint")}</span>
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[10px] uppercase tracking-wide text-zinc-500">{t(lang, "ai.llm.model")}</span>
                    <input
                      type="text"
                      value={llmDraftModel}
                      onChange={(e) => setLlmDraftModel(e.target.value)}
                      placeholder="local"
                      className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 font-mono text-[11px] text-zinc-200"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[10px] uppercase tracking-wide text-zinc-500">{t(lang, "ai.llm.timeout")}</span>
                    <input
                      type="number"
                      min={10}
                      max={600}
                      value={llmDraftTimeout}
                      onChange={(e) => setLlmDraftTimeout(Number(e.target.value))}
                      title="15–180 recommended"
                      className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 font-mono text-[11px] text-zinc-200"
                    />
                  </label>
                  <label className="flex items-center gap-2 pt-5">
                    <input
                      type="checkbox"
                      checked={llmDraftFailClosed}
                      onChange={(e) => setLlmDraftFailClosed(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-zinc-600"
                    />
                    <span className="text-[11px] text-zinc-300">{t(lang, "ai.llm.failClosedLabel")}</span>
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    className="h-7 gap-1.5 bg-teal-600 px-3 text-[11px] font-bold text-white hover:bg-teal-500"
                    disabled={llmSaveState === "saving"}
                    onClick={() => void saveLlmSetup()}
                  >
                    {llmSaveState === "saving" ? t(lang, "ai.llm.saving") : t(lang, "ai.llm.save")}
                  </Button>
                  <span className="text-[10px] text-zinc-500">
                    {llmSaveState === "ok" ? t(lang, "ai.llm.saveOk") : llmSaveState === "fail" ? t(lang, "ai.llm.saveFail") : t(lang, "ai.llm.saveNote")}
                  </span>
                </div>
              </div>
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>
    </div>
  );
}
