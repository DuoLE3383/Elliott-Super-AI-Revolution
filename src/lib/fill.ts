// Fill model giong trade that — dung chung cho live, backtest, audit.
// Khong fill o gia signal. Khong fill dung trigger. Khong fill = lastPrice tuy tien.
export interface FillInput {
  side: "LONG" | "SHORT";
  trigger: number;      // SL / TP / signal price
  nextOpen: number;      // open nen T+1 — fill som nhat
  high: number; low: number; // high/low nen T+1 de biet trigger co cham khong
  kind: "SL" | "TP" | "TRAIL" | "ENTRY";
}
export interface FillResult {
  fill: number;
  slippedPct: number; // % gia, co dau: + la bat loi
  touched: boolean;   // trigger co cham trong nen T+1 khong
}

const SLIPPAGE_PCT = 0.02; // 0.02% gia — mo hinh co dinh, khong random
const SLIPPAGE_CAP_PCT = 0.15; // qua cap nay -> danh dau slipped, khong giau

export function fillAtNextBar(inp: FillInput): FillResult {
  const { side, trigger, nextOpen, high, low, kind } = inp;
  // Trigger co cham trong nen T+1 khong?
  const touched = trigger >= low && trigger <= high;
  if (!touched) return { fill: nextOpen, slippedPct: 0, touched: false };

  // Fill = trigger + slippage theo huong bat loi, khong phai = trigger
  // LONG SL: fill cao hon trigger. SHORT SL: fill cao hon trigger.
  // LONG TP: fill thap hon trigger. SHORT TP: fill thap hon trigger.
  const adverse = kind === "SL" || kind === "TRAIL" ? 1 : -1;
  const dir = side === "LONG" ? 1 : -1;
  // SL: gia chay nguoc lenh -> fill lech theo huong nguoc lenh
  // TP: gia chay thuan lenh -> fill lech nguoc lai (khop kem hon)
  const slipSign = kind === "SL" || kind === "TRAIL" ? dir : -dir;
  // SHORT SL: dir=-1, slipSign=-1 -> fill = trigger * (1 + 0.02%) -> cao hon trigger, dung
  // LONG SL: dir=+1, slipSign=+1 -> fill = trigger * (1 - 0.02%) -> thap hon trigger, dung
  // TP nguoc lai
  let slippedPct = SLIPPAGE_PCT * slipSign * (side === "SHORT" && (kind === "SL" || kind === "TRAIL") ? -1 : 1);
  // Don gian hoa: tinh truc tiep theo chieu bat loi
  const adversePct = SLIPPAGE_PCT;
  let fill: number;
  if (kind === "SL" || kind === "TRAIL") {
    // Fill te hon trigger: LONG thi thap hon, SHORT thi cao hon
    fill = side === "LONG" ? trigger * (1 - adversePct / 100) : trigger * (1 + adversePct / 100);
    slippedPct = side === "LONG" ? -adversePct : adversePct;
  } else if (kind === "TP") {
    // Fill te hon trigger: LONG thi thap hon, SHORT thi cao hon
    fill = side === "LONG" ? trigger * (1 - adversePct / 100) : trigger * (1 + adversePct / 100);
    slippedPct = side === "LONG" ? -adversePct : adversePct;
  } else {
    // ENTRY: fill = open nen T+1, khong phai gia signal
    fill = nextOpen;
    slippedPct = ((fill - trigger) / trigger) * 100;
  }
  // Cap: neu nextOpen lech qua xa trigger (> cap) thi fill o nextOpen, danh dau slipped
  if (Math.abs(((nextOpen - trigger) / trigger) * 100) > SLIPPAGE_CAP_PCT) {
    fill = nextOpen;
    slippedPct = ((fill - trigger) / trigger) * 100;
  }
  return { fill, slippedPct, touched: true };
}

export const TAKER_FEE_PCT = 0.05; // % tren notional, moi chieu
export function feesRoiPct(leverage: number): number {
  return TAKER_FEE_PCT * 2 * leverage; // ROI % — 0.05*2*20 = 2.00%
}
export function pnlRoiPct(args: { side: "LONG" | "SHORT"; entry: number; exit: number; leverage: number }): number {
  const move = (args.exit - args.entry) / args.entry * 100;
  const gross = (args.side === "LONG" ? move : -move) * args.leverage;
  return gross - feesRoiPct(args.leverage); // net, da tru phi
}

// LIVE: fill = trigger + slippage co dinh, cap boi lastPrice that.
// Neu lastPrice lech qua xa trigger (> cap) thi fill o lastPrice va danh dau slipped.
export function fillLive(args: {
  side: "LONG" | "SHORT";
  kind: "SL" | "TP" | "TRAIL";
  trigger: number;
  lastPrice: number;
}): { fill: number; slippedPct: number; slipped: boolean } {
  const { side, kind, trigger, lastPrice } = args;
  const adv = 0.02; // 0.02% gia
  let modelFill: number;
  if (kind === "SL" || kind === "TRAIL") {
    modelFill = side === "LONG" ? trigger * (1 - adv / 100) : trigger * (1 + adv / 100);
  } else {
    modelFill = side === "LONG" ? trigger * (1 - adv / 100) : trigger * (1 + adv / 100);
  }
  // Cap: neu lastPrice lech > 0.15% gia so voi trigger -> thi truong gap, fill o lastPrice, danh dau slipped
  const lastSlip = ((lastPrice - trigger) / trigger) * 100;
  const gap = side === "LONG" ? -lastSlip : lastSlip; // >0 la bat loi
  if (Math.abs(lastSlip) > 0.15) {
    return { fill: lastPrice, slippedPct: lastSlip, slipped: true };
  }
  // Binh thuong: fill o model, khong chay theo lastPrice loan
  const modelSlip = ((modelFill - trigger) / trigger) * 100;
  return { fill: modelFill, slippedPct: modelSlip, slipped: false };
}
