// ─── TUNE-2 — "NANG CAP CAP 2" (0.3.0): RR + Quality floor cho ca 3 book ───────
// Yeu cau of user: "dung nang cap 'cap2' — only chinh tham so RR and Quality
// floor cho all cac book A B C and luu de xuat o mot o canh o setting o phan
// dry-run, neu ro ly do".
//
// Thiet ke:
//   • CAP 2 = bac tinh chinh NHE — DUNG 2 nhom num each book, not dung gi different:
//       book A Vulcan  — RR: VUL_ATR_STOP_MULT (do rong stop ATR) · floor: VUL_VOL_FACTOR
//       book B Elliott — RR: RR_TP_RATIO (TP = SL × ratio, before here cung 1.4)
//                      floor: bo ba minScore/minAuc/minAcc (Auto panel)
//       book C Wyckoff — RR: WYC_EXIT_SL_PCT (stop cau truc −x%) · floor:
//                      WYC_RPS50_MIN / WYC_RPS120_MIN
//   • De xuat sinh tu SO THAT of tung book (bang VulcanBook / AutoTrade /
//     WyckoffBook, same nguon voi /api/arena) bang LUAT SO thuan (not LLM,
//     same phong cach decidePatch of self-improve) — each de xuat has ly do kem
//     so: WR, payoff (lai TB / lo TB), expectancy, net, phi round-trip.
//   • LUU DE XUAT enter db/tune2-proposal.json (DATA_DIR) — live qua restart;
//     ap = setOverride (runtime, hieu luc tick ke tiep) + syncEngine cho floor
//     book B; trang thai pending/applied/dismissed giu in same file.
//
// Ma tran luat (n = so closed trade, need ≥ TUNE2_MIN_N):
//   RR SIET (A: stop hep lai / B: ratio↑ / C: stop hep lai)
//     when WR ≥ 55% but payoff < 1.15 — nguoi win many that lai TB not du
//     bu lo TB → nang ti le lai/lo hieu qua.
//   RR NOI (A: stop rong exit / B: ratio↓ / C: stop rong exit)
//     when WR ≤ 40% but payoff ≥ 1.6 — each trade win to but too hiem → ha
//    _REQ RR to TP gan hon, danh change WR up.
//   FLOOR NANG when expectancy < 0 — book in progress chay mau → loc tin hieu yeu hon.
//   FLOOR HA NHE (ve huong mac dinh, not down below default) when book khoe
//     (exp ≥ 0.3 · WR ≥ 48% · n ≥ 20) — do not skip lo tin hieu du an.
//   Con lai → giu nguyen (not item).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { db } from "./db";
import { dataFile } from "./data-dir";
import {
  FEE_PCT,
  RR_TP_RATIO,
  VUL_ATR_STOP_MULT,
  VUL_VOL_FACTOR,
  WYC_EXIT_SL_PCT,
  WYC_RPS120_MIN,
  WYC_RPS50_MIN,
  feeRoi,
  pval,
} from "./params";
import { statsFromRois } from "./arena";
import type { BookId, Tune2Cur, Tune2Extra, Tune2File, Tune2Item, Tune2Stats } from "./tune2-types";

// types + hang dung chung client ↔ server — MOT nguon o tune2-types.ts
export type { BookId, Tune2Cur, Tune2Extra, Tune2File, Tune2Item, Tune2Stats };
export { TUNE2_MIN_N } from "./tune2-types";
import { TUNE2_MIN_N } from "./tune2-types";

/** Gia tri HIEN TAI of correct cac num tune-2, read runtime pval (server). */
export function tune2Current(): Record<BookId, Tune2Cur> {
  return {
    a: { rr: 1.4, floor: pval("VUL_VOL_FACTOR", VUL_VOL_FACTOR) },
    b: { rr: 1.4, floor: pval("minScore", 60), floor2: pval("minAuc", 0.8), floor3: pval("minAcc", 70) },
    c: { rr: 1.4, floor: pval("WYC_RPS50_MIN", WYC_RPS50_MIN), floor2: pval("WYC_RPS120_MIN", WYC_RPS120_MIN) },
    d: { rr: 1.4, floor: 60 },
  };
}

/**
 * minScore/minAuc/minAcc book B not nam in params-store (chung live in
 * cfg engine, sync tu Auto panel) — pval("minScore") only correct when ai that already
 * dat key trung ten; NGUON THAT is engine.json. Doc file truc tiep (not
 * import engine.ts — nang + vong) nhu arena.ts lam voi co live.
 */
export function bookBEngineCfg(): { minScore: number; minAuc: number; minAcc: number; leverage: number } | null {
  try {
    const f = dataFile("engine.json");
    if (!existsSync(f)) return null;
    const raw = JSON.parse(readFileSync(f, "utf8")) as {
      cfg?: { minScore?: number; minAuc?: number; minAcc?: number };
      settings?: { leverage?: number };
    };
    const cfg = raw.cfg ?? {};
    return {
      minScore: typeof cfg.minScore === "number" ? cfg.minScore : 60,
      minAuc: typeof cfg.minAuc === "number" ? cfg.minAuc : 0.8,
      minAcc: typeof cfg.minAcc === "number" ? cfg.minAcc : 70,
      leverage: typeof raw.settings?.leverage === "number" && raw.settings.leverage >= 1 ? raw.settings.leverage : 10,
    };
  } catch {
    return null;
  }
}

/** tune2Current() but floor book B fetch tu engine.json (nguon that of panel). */
export function tune2CurrentWithEngine(): Record<BookId, Tune2Cur> {
  const cur = tune2Current();
  const eng = bookBEngineCfg();
  if (eng) cur.b.floor = eng.minScore;
  if (eng) cur.b.floor2 = eng.minAuc;
  if (eng) cur.b.floor3 = eng.minAcc;
  return cur;
}

// ── Do tu DB — same nguon so voi /api/arena (statsFromRois thuan) ────────────

function toTune2Stats(s: ReturnType<typeof statsFromRois>): Tune2Stats {
  return {
    n: s.nClosed,
    wr: s.wr,
    avgWin: s.avgWin,
    avgLoss: s.avgLoss,
    payoff: s.payoff,
    expectancy: s.nClosed ? Math.round((s.netRoi / s.nClosed) * 100) / 100 : 0,
    netRoi: s.netRoi,
  };
}

/** Do ca ba book tu DB. Error DB (ke ca vu hong that) → stats null cho book that,
 *  KHONG nem — trang de xuat must luon render is du DB in progress benh. */
export async function measureTune2Books(): Promise<{ books: Record<BookId, Tune2Stats | null>; bLev: number }> {
  const out: Record<BookId, Tune2Stats | null> = { a: null, b: null, c: null, d: null };
  const eng = bookBEngineCfg();
  const bLev = eng?.leverage ?? 10;
  const one = async (fn: () => Promise<Tune2Stats>): Promise<Tune2Stats | null> => {
    try {
      return await fn();
    } catch (e) {
      console.warn(`[tune2] measure failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  };
  out.a = await one(async () => {
    // L-N4: capitalBefore/After already dead (not con write) — statsFromRois skip; skip khoi select.
    const rows = await db.vulcanBook.findMany({ where: { status: "closed" }, select: { side: true, roePct: true } });
    return toTune2Stats(statsFromRois(rows.map((r) => ({ side: r.side, roi: r.roePct }))));
  });
  out.b = await one(async () => {
    const rows = await db.autoTrade.findMany({ where: { status: "closed", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] }, select: { side: true, pnlPct: true } });
    return toTune2Stats(statsFromRois(rows.map((r) => ({ side: r.side, roi: r.pnlPct }))));
  });
  out.c = await one(async () => {
    const rows = await db.wyckoffBook.findMany({ where: { status: "closed" }, select: { side: true, pnlPct: true } });
    return toTune2Stats(statsFromRois(rows.map((r) => ({ side: r.side, roi: r.pnlPct }))));
  });
  return { books: out, bLev };
}

// ── LUAT SO THUAN — exported cho test ────────────────────────────────────────

const r1 = (v: number): number => Math.round(v * 10) / 10;
const r2 = (v: number): number => Math.round(v * 100) / 100;

interface BookRule {
  /** nang RR hieu qua = siet leg rui ro (A/C: stop hep → mult↓) hay noi leg thuong (B: ratio↑) */
  rrUp: (from: number) => number | null; // null = already o bien
  rrDown: (from: number) => number | null;
  floorUp: (cur: Tune2Cur) => { to: number; extras: Tune2Extra[] } | null;
  floorRestore: (cur: Tune2Cur) => { to: number; extras: Tune2Extra[] } | null;
  rrUpKey: string;
  rrDownKey: string;
  floorUpKey: string;
  floorRestoreKey: string;
}

const clampStep = (from: number, delta: number, lo: number, hi: number, round: (v: number) => number): number | null => {
  const to = round(from + delta);
  if (to === round(from) || to < lo || to > hi) return null;
  return to;
};

const RULES: Record<BookId, BookRule> = {
  a: {
    // stop ATR: hep lai −0.3 (bien 1.2) / rong exit +0.3 (bien 2.8)
    rrUp: (f) => clampStep(f, +0.2, 1.4, 3.0, r1),
    rrDown: (f) => clampStep(f, -0.2, 1.4, 3.0, r1),
    floorUp: (cur) => {
      const to = clampStep(cur.floor, +0.2, 1.0, 2.5, r1);
      return to == null ? null : { to, extras: [] };
    },
    floorRestore: (cur) => {
      if (cur.floor <= 1.5) return null;
      const to = clampStep(cur.floor, -0.1, 1.5, 2.5, r1);
      return to == null ? null : { to, extras: [] };
    },
    rrUpKey: "tune2.rr.up.a",
    rrDownKey: "tune2.rr.down.a",
    floorUpKey: "tune2.floor.up.a",
    floorRestoreKey: "tune2.floor.restore.a",
  },
  b: {
    // ratio thuong: +0.2 (bien 1.0–2.2) / −0.2
    rrUp: (f) => clampStep(f, +0.2, 1.4, 3.0, r1),
    rrDown: (f) => clampStep(f, -0.2, 1.4, 3.0, r1),
    floorUp: (cur) => {
      const to = clampStep(cur.floor, +5, 0, 85, (v) => Math.round(v));
      const f2 = cur.floor2 != null ? clampStep(cur.floor2, +0.02, 0.5, 0.9, r2) : null;
      const f3 = cur.floor3 != null ? clampStep(cur.floor3, +2, 50, 85, (v) => Math.round(v)) : null;
      if (to == null && f2 == null && f3 == null) return null;
      return {
        to: to ?? cur.floor,
        extras: [
          ...(f2 != null && cur.floor2 != null ? [{ param: "minAuc", from: cur.floor2, to: f2 }] : []),
          ...(f3 != null && cur.floor3 != null ? [{ param: "minAcc", from: cur.floor3, to: f3 }] : []),
        ],
      };
    },
    floorRestore: (cur) => {
      // default Auto panel: 60 / 0.8 / 70 — only HA ve huong default, not low hon
      if (cur.floor <= 60 && (cur.floor2 ?? 0.8) <= 0.8 && (cur.floor3 ?? 70) <= 70) return null;
      const to = cur.floor > 60 ? clampStep(cur.floor, -5, 60, 85, (v) => Math.round(v)) : null;
      const f2 = cur.floor2 != null && cur.floor2 > 0.8 ? clampStep(cur.floor2, -0.01, 0.8, 0.9, r2) : null;
      const f3 = cur.floor3 != null && cur.floor3 > 70 ? clampStep(cur.floor3, -1, 70, 85, (v) => Math.round(v)) : null;
      if (to == null && f2 == null && f3 == null) return null;
      return {
        to: to ?? cur.floor,
        extras: [
          ...(f2 != null && cur.floor2 != null ? [{ param: "minAuc", from: cur.floor2, to: f2 }] : []),
          ...(f3 != null && cur.floor3 != null ? [{ param: "minAcc", from: cur.floor3, to: f3 }] : []),
        ],
      };
    },
    rrUpKey: "tune2.rr.up.b",
    rrDownKey: "tune2.rr.down.b",
    floorUpKey: "tune2.floor.up.b",
    floorRestoreKey: "tune2.floor.restore.b",
  },
  c: {
    // stop cau truc: hep lai −1.5 (bien 4.5) / rong exit +1.5 (bien 10)
    rrUp: (f) => clampStep(f, -1.5, 4.5, 10, r1),
    rrDown: (f) => clampStep(f, +1.5, 4.5, 10, r1),
    floorUp: (cur) => {
      const to = clampStep(cur.floor, +5, 50, 80, (v) => Math.round(v));
      const f2 = cur.floor2 != null ? clampStep(cur.floor2, +5, 55, 85, (v) => Math.round(v)) : null;
      if (to == null && f2 == null) return null;
      return {
        to: to ?? cur.floor,
        extras: f2 != null && cur.floor2 != null ? [{ param: "WYC_RPS120_MIN", from: cur.floor2, to: f2 }] : [],
      };
    },
    floorRestore: (cur) => {
      if (cur.floor <= 65 && (cur.floor2 ?? 70) <= 70) return null;
      const to = cur.floor > 65 ? clampStep(cur.floor, -5, 65, 80, (v) => Math.round(v)) : null;
      const f2 = cur.floor2 != null && cur.floor2 > 70 ? clampStep(cur.floor2, -5, 70, 85, (v) => Math.round(v)) : null;
      if (to == null && f2 == null) return null;
      return {
        to: to ?? cur.floor,
        extras: f2 != null && cur.floor2 != null ? [{ param: "WYC_RPS120_MIN", from: cur.floor2, to: f2 }] : [],
      };
    },
    rrUpKey: "tune2.rr.up.c",
    rrDownKey: "tune2.rr.down.c",
    floorUpKey: "tune2.floor.up.c",
    floorRestoreKey: "tune2.floor.restore.c",
  },
    d: {
      rrUp: (f) => clampStep(f, +0.2, 1.4, 3.0, r1),
      rrDown: (f) => clampStep(f, -0.2, 1.4, 3.0, r1),
      floorUp: (cur) => {
        const to = clampStep(cur.floor, +5, 0, 85, (v) => Math.round(v));
        if (to == null || to === cur.floor) return null;
        return { to, extras: [] };
      },
      floorRestore: (cur) => {
        if (cur.floor <= 60) return null;
        const to = clampStep(cur.floor, -5, 60, 85, (v) => Math.round(v));
        if (to == null || to === cur.floor) return null;
        return { to, extras: [] };
      },
      rrUpKey: "tune2.rr.up.d",
      rrDownKey: "tune2.rr.down.d",
      floorUpKey: "tune2.floor.up.d",
      floorRestoreKey: "tune2.floor.restore.d",
    },
};

const PARAM_OF: Record<BookId, { rr: string; floor: string }> = {
  a: { rr: "VUL_ATR_STOP_MULT", floor: "VUL_VOL_FACTOR" },
  b: { rr: "RR_TP_RATIO", floor: "minScore" },
  c: { rr: "WYC_EXIT_SL_PCT", floor: "WYC_RPS50_MIN" },
    d: { rr: "LIQ_RR", floor: "LIQ_FLOOR" },
};

function argsOf(s: Tune2Stats, fee: number, from: number, to: number, extras: Tune2Extra[]): Record<string, string | number> {
  const args: Record<string, string | number> = {
    wr: r1(s.wr),
    pay: r2(s.payoff),
    aw: r2(s.avgWin),
    al: r2(Math.abs(s.avgLoss)),
    n: s.n,
    net: r2(s.netRoi),
    exp: r2(s.expectancy),
    fee: r2(fee),
    from,
    to,
  };
  extras.forEach((e, i) => {
    args[`f${i + 2}param`] = e.param;
    args[`f${i + 2}from`] = e.from;
    args[`f${i + 2}to`] = e.to;
  });
  return args;
}

/**
 * Sinh de xuat cho MOT book theo ma tran luat — THUAN (not DB/fs) to test.
 * fee = % ROI phi round-trip each trade (feeRoi(lev)) — only to trich enter ly do.
 */
export function tune2ItemsForBook(book: BookId, s: Tune2Stats | null, cur: Tune2Cur, fee: number): Tune2Item[] {
  if (!s || s.n < TUNE2_MIN_N) return []; // not yet du du lieu → not phat ngon
  const rule = RULES[book];
  const items: Tune2Item[] = [];

  // ── RR — doc lap voi floor ──────────────────────────────────────────────────
  const rrUp =
    s.wr >= 55 && s.payoff < 1.15 && s.expectancy <= 0.3
      ? rule.rrUp(cur.rr)
      : null;
  const rrDown =
    rrUp == null && s.wr <= 40 && s.payoff >= 1.6 && s.expectancy <= 0.3
      ? rule.rrDown(cur.rr)
      : null;
  if (rrUp != null) {
    items.push({
      book,
      kind: "rr",
      param: PARAM_OF[book].rr,
      extras: [],
      from: cur.rr,
      to: rrUp,
      reasonKey: rule.rrUpKey,
      args: argsOf(s, fee, cur.rr, rrUp, []),
      status: "pending",
      appliedAt: null,
    });
  } else if (rrDown != null) {
    items.push({
      book,
      kind: "rr",
      param: PARAM_OF[book].rr,
      extras: [],
      from: cur.rr,
      to: rrDown,
      reasonKey: rule.rrDownKey,
      args: argsOf(s, fee, cur.rr, rrDown, []),
      status: "pending",
      appliedAt: null,
    });
  }

  // ── floor — doc lap voi RR ──────────────────────────────────────────────────
  const up = s.expectancy < 0 ? rule.floorUp(cur) : null;
  const restore =
    up == null && s.expectancy >= 0.3 && s.wr >= 48 && s.n >= 20 ? rule.floorRestore(cur) : null;
  const floor = up ?? restore;
  if (floor) {
    items.push({
      book,
      kind: "floor",
      param: PARAM_OF[book].floor,
      extras: floor.extras,
      from: cur.floor,
      to: floor.to,
      reasonKey: up ? rule.floorUpKey : rule.floorRestoreKey,
      args: argsOf(s, fee, cur.floor, floor.to, floor.extras),
      status: "pending",
      appliedAt: null,
    });
  }

  return items;
}

// ── Persist (db/tune2-proposal.json — DATA_DIR, live qua restart) ────────────

const TUNE2_FILE = "tune2-proposal.json";

export function loadTune2File(): Tune2File | null {
  try {
    const f = dataFile(TUNE2_FILE);
    if (!existsSync(f)) return null;
    const raw = JSON.parse(readFileSync(f, "utf8")) as Tune2File;
    if (!raw || !Array.isArray(raw.items)) return null;
    return raw;
  } catch {
    return null;
  }
}

export function saveTune2File(f: Tune2File): void {
  try {
    const file = dataFile(TUNE2_FILE);
    mkdirSync(dataFile("."), { recursive: true });
    writeFileSync(file, JSON.stringify(f, null, 2) + "\n", "utf8");
  } catch (e) {
    console.warn(`[tune2] save failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Do + sinh de xuat cho ca 3 book, trang thai pending, LUU file. */
export async function computeTune2File(): Promise<Tune2File> {
  const { books, bLev } = await measureTune2Books();
  const cur = tune2CurrentWithEngine();
  const fee = (lev: number): number => r2(feeRoi(lev)); // % ROI round-trip
  const fees: Record<BookId, number> = { a: fee(5), b: fee(bLev), c: fee(1), d: fee(3) }; // A lev5 · C lev1
  const items = ([ "a", "b", "c" ] as BookId[]).flatMap((book) => tune2ItemsForBook(book, books[book], cur[book], fees[book]));
  const file: Tune2File = { computedAt: new Date().toISOString(), books, items };
  saveTune2File(file);
  return file;
}

/** GET: file has → tra file (not dung DB); not yet has → compute + luu. */
export async function ensureTune2File(): Promise<Tune2File> {
  const existing = loadTune2File();
  if (existing) return existing;
  return computeTune2File();
}

/** Gia tri FEE_PCT mac dinh cho test/tai lieu — re-export to route khoi import them. */
export const TUNE2_FEE_PCT = FEE_PCT;
