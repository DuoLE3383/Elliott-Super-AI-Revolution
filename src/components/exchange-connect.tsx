"use client";

// ExchangeConnect - pill + dropdown connect 4 san tren header /desk.
// BINANCE tai dung BinanceApiCard; MEXC/OKX/BYBIT qua /api/exchange-keys.
// Lop ket noi (key + doc so du) — khong dat lenh tren 3 san moi.

import { useCallback, useEffect, useState } from "react";
import { KeyRound, Loader2, PlugZap, Trash2 } from "lucide-react";
import { BinanceApiCard } from "@/components/binance-api-card";

type Tab = "binance" | "mexc" | "okx" | "bybit";
const TABS: readonly Tab[] = ["binance", "mexc", "okx", "bybit"];

interface XStatus {
  exchange: string; configured: boolean; source: "store" | "env" | null;
  apiKeyMasked: string | null; updatedAt: string | null;
  lastTest: { at: string; ok: boolean; note: string } | null;
}

export function ExchangeConnect() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("mexc");
  const [status, setStatus] = useState<Partial<Record<Tab, XStatus>>>({});
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/exchange-keys", { cache: "no-store" });
      if (r.ok) setStatus((await r.json()) as Partial<Record<Tab, XStatus>>);
    } catch { /* giu trang thai cu */ }
  }, []);

  useEffect(() => { if (open) void load(); }, [open, load]);

  async function act(action: "save" | "test" | "clear") {
    setBusy(true); setMsg(null);
    try {
      const body: Record<string, unknown> = { exchange: tab, action };
      if (action === "save") {
        body.apiKey = apiKey; body.apiSecret = apiSecret;
        if (tab === "okx") body.passphrase = passphrase;
      }
      const r = await fetch("/api/exchange-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; note?: string; status?: XStatus };
      if (j.status) setStatus((s) => ({ ...s, [tab]: j.status as XStatus }));
      if (!r.ok || j.ok === false) {
        setMsg({ ok: false, text: j.error || j.note || `HTTP ${r.status}` });
      } else {
        setMsg({ ok: true, text: action === "test" ? `OK — ${j.note ?? ""}` : action === "save" ? "Da luu key (server, chmod 600)" : "Da xoa key" });
        if (action === "save") { setApiKey(""); setApiSecret(""); setPassphrase(""); }
      }
    } catch {
      setMsg({ ok: false, text: "Khong goi duoc server" });
    } finally { setBusy(false); }
  }

  const st = status[tab];
  const inp = "w-full rounded-md border border-white/15 bg-[#0a0f1a] px-2.5 py-1.5 font-mono text-[11px] text-zinc-100 outline-none focus:border-emerald-400/50";
  const btn = "rounded-md border px-2.5 py-1 text-[10px] font-bold tracking-widest transition-colors disabled:opacity-40";

  return (
    <span className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 rounded-sm border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-[9px] tracking-widest text-amber-300 hover:bg-amber-400/20"
        title="Ket noi san: Binance / MEXC / OKX / Bybit"
      >
        <PlugZap className="h-3 w-3" aria-hidden />
        EXCHANGES
        {TABS.some((t) => t !== "binance" && status[t]?.configured) && (
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden />
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-1.5 max-h-[68vh] w-[330px] max-w-[92vw] overflow-y-auto desk-scroll rounded-xl border border-white/10 bg-[#0a0f1a]/95 p-2.5 font-mono text-xs text-zinc-200 shadow-2xl backdrop-blur">
          <div className="mb-2 flex items-center gap-1">
            {TABS.map((x) => (
              <button key={x} type="button" onClick={() => { setTab(x); setMsg(null); }}
                className={`rounded-sm px-2 py-0.5 text-[10px] font-bold tracking-widest ${tab === x ? "border border-emerald-400/40 bg-emerald-400/10 text-emerald-300" : "border border-white/10 text-zinc-400 hover:text-zinc-200"}`}>
                {x.toUpperCase()}
              </button>
            ))}
            <button type="button" className="ml-auto text-zinc-500 hover:text-zinc-200" onClick={() => setOpen(false)} aria-label="Dong">✕</button>
          </div>

          {tab === "binance" ? (
            <BinanceApiCard lang="en" />
          ) : (
            <div className="space-y-1.5">
              <p className="flex items-center gap-1.5 text-[10px]">
                {st?.configured ? (
                  <>
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden />
                    <span className="text-emerald-300">connected ({st.source}) · {st.apiKeyMasked}</span>
                  </>
                ) : (
                  <>
                    <span className="h-1.5 w-1.5 rounded-full bg-zinc-600" aria-hidden />
                    <span className="text-zinc-500">chua ket noi — dan API key de test so du</span>
                  </>
                )}
              </p>
              {st?.lastTest && (
                <p className={`text-[10px] ${st.lastTest.ok ? "text-emerald-400/80" : "text-rose-400/80"}`}>
                  last test: {st.lastTest.note} · {new Date(st.lastTest.at).toLocaleString("en-GB")}
                </p>
              )}
              {tab === "okx" && (
                <label className="block">
                  <span className="mb-0.5 block text-[9px] tracking-widest text-zinc-500">PASSPHRASE</span>
                  <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} className={inp} placeholder="OKX passphrase" autoComplete="off" />
                </label>
              )}
              <label className="block">
                <span className="mb-0.5 flex items-center gap-1 text-[9px] tracking-widest text-zinc-500"><KeyRound className="h-3 w-3" aria-hidden /> API KEY</span>
                <input value={apiKey} onChange={(e) => setApiKey(e.target.value)} className={inp} placeholder={`${tab.toUpperCase()}_API_KEY`} autoComplete="off" />
              </label>
              <label className="block">
                <span className="mb-0.5 block text-[9px] tracking-widest text-zinc-500">API SECRET</span>
                <input type="password" value={apiSecret} onChange={(e) => setApiSecret(e.target.value)} className={inp} placeholder="••••••••" autoComplete="off" />
              </label>
              {msg && <p className={`text-[10px] ${msg.ok ? "text-emerald-400" : "text-rose-400"}`}>{msg.text}</p>}
              <div className="flex gap-1.5 pt-0.5">
                <button type="button" disabled={busy || !apiKey || !apiSecret} onClick={() => void act("save")}
                  className={`${btn} border-emerald-400/40 bg-emerald-400/10 text-emerald-300 hover:bg-emerald-400/20`}>
                  {busy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : "LUU"}
                </button>
                <button type="button" disabled={busy} onClick={() => void act("test")}
                  className={`${btn} border-sky-400/40 bg-sky-400/10 text-sky-300 hover:bg-sky-400/20`}>TEST</button>
                <button type="button" disabled={busy} onClick={() => void act("clear")}
                  className={`${btn} ml-auto border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20`}>
                  <Trash2 className="h-3 w-3" aria-hidden />
                </button>
              </div>
              <p className="pt-1 text-[9px] leading-relaxed text-zinc-600">
                read-only test · secret khong bao gio hien thi lai · key nam server chmod 600. Lenh that tren MEXC/OKX/Bybit chua hoat dong.
              </p>
            </div>
          )}
        </div>
      )}
    </span>
  );
}
