#!/usr/bin/env python3
# patch_flashautodev.py - AUTODEV ON MAC DINH + FLASH AUTODEV TUNE + SIM LABEL.
#   1. src/lib/autodev.ts - autodevEnabled(): mac dinh ON khi boot (truoc day
#      env AUTO_DEV phai bat tuong minh). Van tat bang env AUTO_DEV=0/false/off
#      hoac param AUTO_DEV=0. Luu y: sweep van refuse khi tree dirty (giu nguyen
#      safety) - phan tune flash ben duoi KHONG phu thuoc git.
#   2. src/lib/flashEngine.ts - FLASH AUTODEV: bo tune dinh huong (khong LLM)
#      moi 120p & >=10 lenh close moi, tinh R = pnlPct/(slPct*lev) tu lich su
#      flash closed:
#        winR < 1.3R & WR < 50%   -> tp nho x0.85 (TP gan hon, de cham hon)
#        lossR < -1.4R            -> SL rong x1.15 + lev giam x0.85 (fee/gap)
#        PF >= 1.3 & WR >= 55% & winR >= 1.5R -> tp rong x1.1 (winner chay)
#      he so ghi ~/.elliott-flash-tune.json; flashScan ap truoc hardGate:
#      sl chi RONG [1.0..1.6], tp hai chieu [0.6..1.6], lev chi GIAM [0.6..1.0].
#      Tat: FLASH_TUNE=0; xoa file tune = reset 1/1/1.
#   3. src/components/desk/time-sales.tsx + prints.tsx - dan nhan SIM (2 panel
#      mo phong tren /desk de khong lan voi so lieu that).
# Idempotent 2-pha: marker per-file, backup .bak_flashautodev khong ghi de.
import os, shutil, sys

AUT = os.path.join("src", "lib", "autodev.ts")
FE = os.path.join("src", "lib", "flashEngine.ts")
TS = os.path.join("src", "components", "desk", "time-sales.tsx")
PR = os.path.join("src", "components", "desk", "prints.tsx")
BAK = ".bak_flashautodev"

AUT_EDITS = [
    (
        """  const envOff = !/^(1|true|on)$/i.test(process.env.AUTO_DEV ?? ""); // mac dinh TAT
  if (envOff) return false;""",
        """  // AUTO DEV MAC DINH ON khi boot (yeu cau) - env AUTO_DEV=0/false/off hoac
  // param AUTO_DEV=0 de tat. Truoc day env phai bat tuong minh (mac dinh TAT).
  if (/^(0|false|off)$/i.test(process.env.AUTO_DEV ?? "")) return false;""",
        "default-on",
    ),
]

FE_EDITS = [
    (
        'const METHOD = "flash";',
        '''const METHOD = "flash";
// --- FLASH AUTODEV - tu tinh chinh slPct/tpPct/lev theo lich su close ---
// Khong LLM, khong sua code: moi FLASH_TUNE_INTERVAL_MIN phut (mac dinh 120)
// va it nhat FLASH_TUNE_MIN_NEW lenh close moi (mac dinh 10), doc cac lenh
// flash closed keo tu lan tune truoc, R = pnlPct/(slPct*lev):
//   winR < 1.3R & WR < 50%  -> tp nho x0.85 (TP gan hon, de cham hon)
//   lossR < -1.4R           -> SL rong x1.15 + lev giam x0.85 (fee/gap)
//   PF >= 1.3 & WR >= 55% & winR >= 1.5R -> tp rong x1.1 (winner chay)
// He so ghi ~/.elliott-flash-tune.json; flashScan ap truoc hardGate:
//   sl chi RONG [1.0..1.6], tp hai chieu [0.6..1.6], lev chi GIAM [0.6..1.0].
// Tat: FLASH_TUNE=0. Xoa file tune = reset ve 1/1/1.
const TUNE_ON = process.env.FLASH_TUNE !== "0";
const TUNE_FILE = process.env.FLASH_TUNE_FILE || path.join(os.homedir(), ".elliott-flash-tune.json");
const TUNE_MIN_NEW = Number(process.env.FLASH_TUNE_MIN_NEW || 10);
const TUNE_INTERVAL_MS = Number(process.env.FLASH_TUNE_INTERVAL_MIN || 120) * 60_000;
type Tune = { sl: number; tp: number; lev: number };
type TuneFile = Tune & { ts: number; lastTs: number; n: number; wr: number; winR: number; lossR: number; pf: number };
const tuneClamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
function readTune(): Tune {
  if (!TUNE_ON) return { sl: 1, tp: 1, lev: 1 };
  try {
    const f = JSON.parse(fs.readFileSync(TUNE_FILE, "utf8")) as Partial<TuneFile>;
    return { sl: tuneClamp(Number(f.sl) || 1, 1, 1.6), tp: tuneClamp(Number(f.tp) || 1, 0.6, 1.6), lev: tuneClamp(Number(f.lev) || 1, 0.6, 1) };
  } catch { return { sl: 1, tp: 1, lev: 1 }; }
}
let tuning = false;
async function flashTune(): Promise<void> {
  if (!TUNE_ON || tuning) return;
  tuning = true;
  try {
    let prev: TuneFile = { ...readTune(), ts: 0, lastTs: 0, n: 0, wr: 0, winR: 0, lossR: 0, pf: 0 };
    try { prev = { ...prev, ...(JSON.parse(fs.readFileSync(TUNE_FILE, "utf8")) as Partial<TuneFile>) }; } catch { /* file moi */ }
    if (Date.now() - prev.ts < TUNE_INTERVAL_MS) return;
    const rows = await db.autoTrade.findMany({
      where: { methodId: METHOD, status: "closed", exitTime: { gt: new Date(prev.lastTs || 0) } },
      select: { pnlPct: true, slPct: true, leverage: true, exitTime: true },
    });
    if (rows.length < TUNE_MIN_NEW) return;
    const R = (t: { pnlPct: number | null; slPct: number; leverage: number }): number => {
      const d = (Number(t.slPct) || 1) * (Number(t.leverage) || 1);
      return d > 0 ? (Number(t.pnlPct) || 0) / d : 0;
    };
    const wins = rows.filter((t) => (Number(t.pnlPct) || 0) > 0).map(R);
    const losses = rows.filter((t) => (Number(t.pnlPct) || 0) <= 0).map(R);
    const avg = (a: number[]): number => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
    const winR = avg(wins);
    const lossR = avg(losses);
    const wr = wins.length / rows.length;
    const gp = wins.reduce((s, x) => s + Math.max(0, x), 0);
    const gl = losses.reduce((s, x) => s + Math.abs(Math.min(0, x)), 0);
    const pf = gl > 0 ? gp / gl : gp > 0 ? 9.99 : 0;
    let { sl, tp, lev } = prev;
    const acts: string[] = [];
    if (winR > 0 && winR < 1.3 && wr < 0.5) {
      const o = tp; tp = tuneClamp(tp * 0.85, 0.6, 1.6);
      if (tp !== o) acts.push("tp " + o.toFixed(2) + "->" + tp.toFixed(2));
    }
    if (lossR < -1.4) {
      const o = sl; sl = tuneClamp(sl * 1.15, 1, 1.6);
      if (sl !== o) acts.push("sl " + o.toFixed(2) + "->" + sl.toFixed(2));
      const ol = lev; lev = tuneClamp(lev * 0.85, 0.6, 1);
      if (lev !== ol) acts.push("lev " + ol.toFixed(2) + "->" + lev.toFixed(2));
    }
    if (pf >= 1.3 && wr >= 0.55 && winR >= 1.5) {
      const o = tp; tp = tuneClamp(tp * 1.1, 0.6, 1.6);
      if (tp !== o) acts.push("tp " + o.toFixed(2) + "->" + tp.toFixed(2));
    }
    const lastTs = rows.reduce((m, t) => Math.max(m, t.exitTime ? +new Date(t.exitTime) : 0), prev.lastTs);
    const next: TuneFile = { ts: Date.now(), lastTs, n: rows.length, wr: Math.round(wr * 100), winR: Math.round(winR * 100) / 100, lossR: Math.round(lossR * 100) / 100, pf: Math.round(pf * 100) / 100, sl, tp, lev };
    fs.writeFileSync(TUNE_FILE, JSON.stringify(next));
    console.log("[flash-tune] n=" + rows.length + " wr=" + next.wr + "% winR=" + next.winR + "R lossR=" + next.lossR + "R pf=" + next.pf + (acts.length ? " -> " + acts.join(", ") : " -> giu nguyen"));
  } catch (e) {
    console.error("[flash-tune] error: " + (e instanceof Error ? e.message : e));
  } finally { tuning = false; }
}''',
        "tuner",
    ),
    (
        """  scanning = true;
  try {""",
        """  scanning = true;
  try {
    await flashTune();""",
        "scan-hook",
    ),
    (
        "      const stake = clampStake(STAKE_PCT);",
        """      // FLASH AUTODEV - ap he so tune: sl chi rong, tp hai chieu, lev chi giam.
      const tune = readTune();
      slPct = Math.max(0.3, slPct * tune.sl);
      tpPct = Math.max(slPct * 1.2, tpPct * tune.tp);
      lev = clampLev(lev * tune.lev);
      const stake = clampStake(STAKE_PCT);""",
        "apply",
    ),
]

TS_EDITS = [
    (
        """        <span className="min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
          time &amp; sales \u00b7 usdt-m
        </span>""",
        """        <span className="flex min-w-0 items-center gap-1.5 truncate text-[10px] tracking-wider text-zinc-400">
          time &amp; sales \u00b7 usdt-m
          <span className="shrink-0 rounded bg-amber-400/15 px-1 py-px text-[8px] font-bold tracking-[0.14em] text-amber-400">SIM</span>
        </span>""",
        "sim-badge",
    ),
]

PR_EDITS = [
    (
        """          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 pulse-dot" />
          live""",
        """          <span className="h-1.5 w-1.5 rounded-full bg-amber-400 pulse-dot" />
          sim""",
        "sim-label",
    ),
]

def load(path):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    return open(path, encoding="utf-8").read()

def apply(src, edits, marker, label, path):
    if marker in src:
        print(f"da patch ({label}) - bo qua."); return src, False
    for i, (old, new, name) in enumerate(edits, 1):
        n = src.count(old)
        if n != 1:
            key = old.strip().splitlines()[0][:60]
            print(f"  [anchor fail {label}#{i}:{name}] grep -nF {key!r} {path} (x{n})"); sys.exit(2)
        src = src.replace(old, new)
    return src, True

def main():
    aut_src = load(AUT)
    fe_src = load(FE)
    ts_src = load(TS)
    pr_src = load(PR)
    aut_new, aut_chg = apply(aut_src, AUT_EDITS, "MAC DINH ON", "autodev", AUT)
    fe_new, fe_chg = apply(fe_src, FE_EDITS, "FLASH AUTODEV", "flashEngine", FE)
    ts_new, ts_chg = apply(ts_src, TS_EDITS, ">SIM</span>", "time-sales", TS)
    pr_new, pr_chg = apply(pr_src, PR_EDITS, "bg-amber-400 pulse-dot", "prints", PR)
    if not aut_chg and not fe_chg and not ts_chg and not pr_chg:
        print("ca bon file da patch - khong lam gi."); return
    for path, new, chg in [(AUT, aut_new, aut_chg), (FE, fe_new, fe_chg), (TS, ts_new, ts_chg), (PR, pr_new, pr_chg)]:
        if not chg: continue
        bak = path + BAK
        if not os.path.exists(bak):
            shutil.copy2(path, bak); print(f"  backup: {bak}")
        open(path, "w", encoding="utf-8").write(new)
        print(f"+ sua {path}")
    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
