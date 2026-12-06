#!/usr/bin/env python3
# patch_liveui.py - nut LIVE/DRY-RUN tren /auto thanh nut THAT:
# hai-buoc-xac-nhan -> POST /api/engine {action: liveStart|liveStop}.
# Backend da co san: engineLiveStart (keys + test + canTrade), mirror book B
# -> lenh Binance that qua LiveBook; dry-run ledger khong doi.
# Idempotent: chay nhieu lan khong loi. Backup .bak_liveui.
import os, shutil, sys

TOP = os.path.join("src", "components", "auto", "topbar.tsx")
PAGE = os.path.join("src", "app", "auto", "page.tsx")

OLD1 = r'''  /** open/close the cau hinh Binance API ben below */
  onToggleApiCard: () => void;
  apiCardOpen: boolean;
}

export function AutoTopbar({ liveOn, dryOn, breadth, notifCount = 0, onStartAll, onStopAll, onToggleApiCard, apiCardOpen }: Props) {
  const [binance, setBinance] = useState<BinanceStatus | null>(null);
  const [busy, setBusy] = useState<"start" | "stop" | null>(null);
  const busyRef = useRef(false);

  const loadBinance = useCallback'''
NEW1 = r'''  /** open/close the cau hinh Binance API ben below */
  onToggleApiCard: () => void;
  apiCardOpen: boolean;
  /** thong bao ket qua liveStart/liveStop len toast trang */
  onLiveNote?: (ok: boolean, note: string) => void;
}

export function AutoTopbar({ liveOn, dryOn, breadth, notifCount = 0, onStartAll, onStopAll, onToggleApiCard, apiCardOpen, onLiveNote }: Props) {
  const [binance, setBinance] = useState<BinanceStatus | null>(null);
  const [busy, setBusy] = useState<"start" | "stop" | null>(null);
  const busyRef = useRef(false);

  // ── LIVE toggle — hai buoc xac nhan, goi /api/engine liveStart/liveStop ──
  const [confirmLive, setConfirmLive] = useState(false);
  const [liveBusy, setLiveBusy] = useState(false);
  const confirmTimer = useRef<number | null>(null);

  const setLive = async (on: boolean) => {
    if (liveBusy) return;
    setLiveBusy(true);
    try {
      const res = await fetch("/api/engine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: on ? "liveStart" : "liveStop" }),
      });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; note?: string; error?: string };
      onLiveNote?.(j.ok === true, j.note ?? j.error ?? (j.ok ? "LIVE updated" : "live action failed"));
      setConfirmLive(false);
    } catch (e) {
      onLiveNote?.(false, e instanceof Error ? e.message : "network error");
    } finally {
      setLiveBusy(false);
    }
  };

  const clickLive = () => {
    if (liveOn || liveBusy) return;
    if (!confirmLive) {
      setConfirmLive(true);
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
      confirmTimer.current = window.setTimeout(() => setConfirmLive(false), 5000);
      return;
    }
    void setLive(true);
  };

  const clickDry = () => {
    if (!liveOn || liveBusy) return;
    void setLive(false);
  };

  const loadBinance = useCallback'''
OLD2 = r'''        {/* Mode: LIVE / DRY-RUN — nhom card has vien nhu mockup */}
        <div className="flex items-center gap-1.5 rounded-xl border border-[#24365c] bg-[#0b1424] px-2 py-1.5">
          <span className="hidden text-[10px] font-semibold uppercase tracking-wide text-zinc-500 sm:block">Mode</span>
          <span
            className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] font-bold ${
              liveOn ? "border-emerald-600 bg-emerald-950/60 text-emerald-300 shadow-[0_0_10px_rgba(34,197,94,0.25)]" : "border-zinc-800 bg-zinc-950/60 text-zinc-600"
            }`}
          >
            {liveOn && <span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400 align-middle" aria-hidden />}
            LIVE
          </span>
          <span
            className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] font-bold ${
              !liveOn && dryOn ? "border-teal-700 bg-teal-950/50 text-teal-300" : "border-zinc-800 bg-zinc-950/60 text-zinc-600"
            }`}
            title="Dry-run"
          >
            DRY-RUN
          </span>
        </div>

        {/* Session */}'''
NEW2 = r'''        {/* Mode: LIVE / DRY-RUN — nut that: liveStart/liveStop qua /api/engine */}
        <div className="flex items-center gap-1.5 rounded-xl border border-[#24365c] bg-[#0b1424] px-2 py-1.5">
          <span className="hidden text-[10px] font-semibold uppercase tracking-wide text-zinc-500 sm:block">Mode</span>
          <button
            type="button"
            onClick={clickLive}
            disabled={liveBusy || !connected}
            title={
              !connected
                ? "Cần cấu hình Binance API key (bấm pill Binance API) trước khi bật LIVE"
                : liveOn
                  ? "LIVE đang bật — lệnh Book B đang mirror lên sàn thật"
                  : confirmLive
                    ? "Bấm lần nữa để XÁC NHẬN bật LIVE (lệnh thật)"
                    : "Bật LIVE — lệnh Book B sẽ được mirror thành lệnh Binance thật"
            }
            aria-pressed={liveOn}
            className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              liveOn
                ? "border-emerald-600 bg-emerald-950/60 text-emerald-300 shadow-[0_0_10px_rgba(34,197,94,0.25)]"
                : confirmLive
                  ? "animate-pulse border-amber-500 bg-amber-950/50 text-amber-300"
                  : "border-zinc-800 bg-zinc-950/60 text-zinc-600 hover:border-zinc-600 hover:text-zinc-400"
            }`}
          >
            {liveBusy ? "…" : liveOn ? "LIVE" : confirmLive ? "XÁC NHẬN LIVE?" : "LIVE"}
            {liveOn && <span className="ml-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400 align-middle" aria-hidden />}
          </button>
          <button
            type="button"
            onClick={clickDry}
            disabled={liveBusy || !liveOn}
            title={liveOn ? "Tắt LIVE — quay lại dry-run thuần (lệnh open trên sàn tự quản)" : "Dry-run đang chạy"}
            aria-pressed={!liveOn}
            className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] font-bold transition-colors disabled:cursor-not-allowed ${
              !liveOn && dryOn
                ? "border-teal-700 bg-teal-950/50 text-teal-300"
                : liveOn
                  ? "border-zinc-700 bg-zinc-950/60 text-zinc-400 hover:border-rose-500 hover:text-rose-300"
                  : "border-zinc-800 bg-zinc-950/60 text-zinc-600"
            }`}
          >
            DRY-RUN
          </button>
        </div>

        {/* Session */}'''
OLD3 = r'''          onToggleApiCard={toggleApiCard}
          apiCardOpen={apiCardOpen}
        />'''
NEW3 = r'''          onToggleApiCard={toggleApiCard}
          apiCardOpen={apiCardOpen}
          onLiveNote={(ok, note) => pushToastRef.current({ kind: ok ? "success" : "error", text: note })}
        />'''

def patch(path, pairs, tag):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    src = open(path, encoding="utf-8").read()
    changed = False
    for old, new in pairs:
        if new in src:
            continue
        if old not in src:
            print(f"  [anchor fail] {path} - grep -n 'liveStart|Mode: LIVE' {path}"); sys.exit(2)
        src = src.replace(old, new, 1)
        changed = True
    if changed:
        bak = path + ".bak_" + tag
        if not os.path.exists(bak):
            shutil.copy2(path, bak); print(f"  backup: {bak}")
        open(path, "w", encoding="utf-8").write(src)
        print(f"+ live toggle wired: {path}")
    else:
        print(f"da ton tai - bo qua: {path}")

def main():
    patch(TOP, [(OLD1, NEW1), (OLD2, NEW2)], "liveui")
    patch(PAGE, [(OLD3, NEW3)], "liveui")
    print("  build lai: npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
