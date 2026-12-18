// ─── PARAMS — MOT file config dung chung cho toan bo app ─────────────────────
// "cac tham so should dua enter 1 file config rieng dung chung cho toan bo"
//
// Moi hang so tinh chinh (tham so) of engine live o here, chia nhom ro rang to
// finetune that not must ra soat 6-7 file. File this is NGUON DINH NGHIA duy
// most; cac module (bcast-gate, universe, xgb, engine, llm…) import tu here
// and re-export to cho old not change import — re-export not tao ban why,
// should still correct nguyen tac "mot thuat toan + mot database".
//
// Cach finetune an toan: chinh gia tri → `npx tsx scripts/test-*.ts` chay bo
// test lien quan → `npm run build` → deploy. Moi tham so has comment noi ro no
// keo Prob/chat luong theo huong nao.

import { HARD_MAX_LEV, HARD_MAX_STAKE_PCT } from "./hard-limits";
export { HARD_MAX_LEV, HARD_MAX_STAKE_PCT, HARD_MAX_SL_ROI_PCT, hardLev, hardStake, hardSlRoiCap } from "./hard-limits";

// ── 1 · BROADCAST — tin "TOP coin tiem nang" 5 phut up Telegram ─────────────

/** $7M 24h quote volume — below muc this coin is sa mac, not dang dang. */
export const BCAST_VOL_MIN = 7e6;
/** TP1 ≥ +5% tu entry — tin hieu must con "duong di" then new hua hen. */
export const BCAST_PL1_MIN = 5;
/** So coin toi da each tin broadcast. */
export const BCAST_TOP_N = 2;
/** Chong lap: 1 coin (moi khung gio) only is broadcast lai after each 3 gio.
 *  RUNE 30m xuat current 4 lan in 15 phut (4:11/4:15/4:21/4:25) because `seen` old
 *  only dung to tag ⚡NEW chu not block re-pick — here is ban va. */
export const BCAST_REPEAT_MS = 3 * 60 * 60_000;
/** Chong tin hieu tu mau thuan — ap luc mua ban (taker) lech han phia ben that
 *  then type: BUY when ap luc mua ≤ 42% hay SELL when ap luc mua ≥ 58% is dam
 *  enter phe in progress ap dao. */
export const PRESSURE_FLOOR_LONG = 42; // BUY is block when ap luc mua ≤ 42%
export const PRESSURE_CAP_SHORT = 58; // SELL is block when ap luc mua ≥ 58%

// ── 1b · SCAN DIGEST — tin "QUET LENH · TOP 10" 8 gio/lan ────────────────────
// "them tin nhan scan trade enter telegram, tin nhan scan top 10 coin only thong
// bao 8 tieng 1 lan" — tong hop 10 combo tot most theo diem model (KE CA combo
// not yet reach cong, kem ly do) gui DEU DINH 8h/lan; tin "TOP coin reach cong" 5
// phut old KHONG con tu gui nua (phan quyet still cap nhat panel each 5 phut).
/** Nhip gui tin tong hop quet — 8 gio. */
export const SCAN_DIGEST_EVERY_MS = 8 * 3_600_000;
/** Lech pha so voi bucket universe (0/8/16h) — digest roi enter 4/12/20h to hai
 *  tin dai not don mot luc. */
export const SCAN_DIGEST_OFFSET_MS = 4 * 3_600_000;
/** So coin toi da in tin quet. */
export const SCAN_DIGEST_TOP_N = 10;
/** So combo tot most is lam giau ky thuat (kline fetch) before when chon 10. */
export const SCAN_DIGEST_POOL = 14;

// ── 2 · NGUONG CHAT LUONG CHUNG — MAC DINH of setpoint duy most ──────────────
// Bo ba below here is fallback when engine not yet has cfg (runtime fetch tu
// cfg.minScore/minAuc/minAcc — chinh above Auto panel, xem AUTO_DEFAULTS in
// autotrade.ts). Cung bo ba this ap cho MOI tang: open trade, bu DCA, dang broadcast.
/** Diem toi thieu — scoreOf = (AUC−0.5)×100 + (ACC−50) + tin cay×CONF_W.
 *  AUC .8 + ACC 70 cho san 30+20 = 50 → diem 60 con yeu cau tin cay ≥ ~2/3:
 *  model reach nguong metrics but thieu tu tin still is giu lai.
 *  NOTE 31/10: prob dau enter already qua calibration (§6c) should "tin cay" is so
 *  trung thuc — moi nghi ngo prob phong must sua o §6c, not ha weight mu. */
export const BCAST_SCORE_MIN = 55; // was 60, champion avg is 0.62, live 0.60-0.72
/** Nguong AUC of model — 0.8 nghia is model must xep hang that su gioi above tap
 *  validation (out-of-sample), only hon tung dong xu is not du tin. */
export const BCAST_AUC_MIN = 0.60; // was 0.8, champion latest is 0.48-0.73, 0.8 never passes
/** Nguong ACC of model — user noi tu 80 down 70 (31/10): still loc sach nhieu
 *  32–38 diem, but kenh not con im lang trien mien because nguong 80. */
export const BCAST_ACC_MIN = 70;

// ── 3 · UNIVERSE SCAN — "ATR + trending, re-ranks every 8h" ──────────────────
// (danh sach cap UNIVERSE is DATA — nam in universe.ts, not must tham so)

/** Khung klines dung cham diem universe. */
export const UNIVERSE_INTERVAL = "1h";
/** Nhip xep hang lai universe — each 8 gio. */
export const UNIVERSE_SCAN_MS = 8 * 3_600_000;
/** Do dai cua book cham diem — 240 klines 1h = 10 ngay gia close. */
export const UNIVERSE_LOOKBACK_CANDLES = 10 * 24;
/** Top N "trending pairs" cong bo (UI card + Telegram + fallback watchlist). */
export const UNIVERSE_TOP = 60;
export const UNIVERSE_MIN_QUOTE_VOL_7D = 30_000_000;
/** So dong hien thi in tin universe broadcast. */
export const UNIVERSE_BCAST_TOP = 5;
/** So klines toi thieu mot cap must has in scan new du tu cach cham rank. */
export const UNIVERSE_MIN_CANDLES = 55;

// ── 4 · TRADING SESSIONS — tin "SAP MO PHIEN" 4 phien toan cau ───────────────
// (gio open phien — SESSIONS — is DATA lich su thi truong, nam in market.ts)

/** Cap + khung dung compute thong ke Bull%/drift cho tin phien. */
export const SESS_SYMBOL = "BTCUSDT";
export const SESS_INTERVAL = "1h";
/** So klines nap cho thong ke — 5000 × 1h, same cua book panel in progress load. */
export const SESS_KLINE_COUNT = 5000;
/** Bao TRUOC open phien bao nhieu phut. */
export const SESS_EARLY_MIN = 5;
/** Tick muon in bao nhieu phut after gio open still gui bu "VUA MO". */
export const SESS_LATE_WINDOW_MIN = 10;
/** Nhip scheduler check toi han — 60s (each pass already tu dedupe). */
export const SESS_TICK_MS = 60_000;
/** Chieu huong phien toi — 3 vung Bull%: only dam goi LONG/SHORT when lech ro
 *  (≥60% / ≤40% klines increase), between is SIDEWAYS. Het kieu "SIDEWAYS that P≈50%". */
export const SESS_BULL_LONG_MIN = 60; // Bull% ≥ 60 → LONG
export const SESS_BULL_SHORT_MAX = 40; // Bull% ≤ 40 → SHORT
/** Nguong composite verdict (session-forecast.ts): |diem| ≥ band → BULL/BEAR,
 *  con lai NEUTRAL. Panel /ai chinh is (0.2.60). */
export const SESS_CALL_BAND = 25;
/** Trong so phieu "liquidation" in composite verdict (0.2.69) — radar
 *  squeeze (OI + L/S + taker + funding) up thanh phieu thu 10. Mac dinh 2.5
 *  = phieu don LON NHAT (exceed session/regime 2.0): cascade thanh khoan mac
 *  gia phien manh hon thong ke lich. 0 = tat (only con dong ⛓ thong bao);
 *  chinh runtime above panel /ai, toi da 4 (~25% tong phieu). */
export const SESS_LIQ_WEIGHT = 2.5;
/** So klines 1d nap cho thong ke chu ky lich (session-forecast deepDaily).
 *  2000 ≈ 5,5 nam — toi da huu ich above Binance futures (~7 nam has that).
 *  Cap new listing tu ngan lai theo du lieu has. */
export const CYCLE_DAYS = 2000;

// ── 4b · TELEGRAM NOTIFY — tat on + BAO DONG (0.2.71) ────────────────────────
// Triet ly 3 tang: (1) ALERT — su kien chu bot PHAI biet ngay, not tat is;
// (2) DIGEST — hourly/daily already gop du (bang trade 0.2.70); (3) MUTE — tin rom
// not hanh dong is, tat theo loai o TG_MUTE.

/** Loai tin Telegram is TAT — danh sach cach nhau boi dau phay, chon in:
 *  near (⚠️ NEAR TP/SL), veto (🛑 LLM VETO), autopsy (🔬 per-trade autopsy),
 *  scan (tin TOP-coin), close (🤖 AUTO CLOSE — can than: mat push ket qua,
 *  hourly digest still con bang trade). Mac dinh "near,veto": hai loai this CHAC
 *  CHAN xa correct ~2 tin/trade + each entry is block, that chu bot not hanh dong
 *  is gi — bot tu xu. Rong = bat lai all. Chinh runtime above /ai. */
export const TG_MUTE = "near,veto";
/** Bao dong 🔴 LOSS STREAK after each N loss LIEN TIEP (each boi N bao lai 1 lan:
 *  4, 8, 12...; win is reset). Chuoi loss = tin hieu regime mismatch —
 *  model in progress giao dich wrong thi truong. 0 = tat. Chinh runtime above /ai. */
export const TG_STREAK_ALERT = 4;
/** Bao dong 🔴 DRAWDOWN when von cham muc dinh 24h × (1 − x%) — only ban DUNG
 *  LAN cham nguong (crossing), hoi ve above roi pha them new ban tiep. 0 = tat.
 *  Chinh runtime above /ai. */
export const TG_DD_ALERT = 5;

// ── 4c · FLIP GATE + SL/TP LEVERAGE (0.2.72) ────────────────────────────────
// Data 0.2.71: 97 closed trade has ~75 flip net −105% ROI in when TP:SL is 16:6
// (duong) → exit engine chay mau, KHONG must entry. Hai nut vit:

/** FLIP BAT DOI XUNG — lat chieu must chac chan HON open trade (mot flip ton
 *  exit + entry new + reset SL/TP). prob THEO PHIA MOI (bias SHORT → 1−prob)
 *  must ≥ nguong this, in when enter trade thuong only need exceed noise band.
 *  0.5 = tat (ha ve muc enter trade). Mac dinh 0.62: between noise band (~0.56)
 *  and tin hieu manh (0.70). Chinh runtime above /ai. */
export const FLIP_PROB_MIN = 0.62;

/** SHORT CHON LOC (0.2.87) — "ra book thay SHORT win te hon LONG": thi truong
 *  crypto troi up dai han, SHORT cam dau theo tin hieu "vua du gate" is phan
 *  chay mau large most of book. Enter trade SHORT MOI (not must flip — flip already has
 *  FLIP_PROB_MIN rieng) must chac chan theo phia ngan toi thieu muc this:
 *  confidence-toward-short = 1 − prob ≥ SHORT_PROB_MIN (0.60 = prob ≤ 0.40,
 *  tuc chat hon san bias 0.44 mot bac). LONG giu nguyen noise band — bat doi
 *  xung CO SO LIEU, not must cam compute. ≤ 0.5 = tat (doi xung nhu old).
 *  Chinh runtime nhom Flip / SL-TP above /ai. */
export const SHORT_PROB_MIN = 0.6;
/** Flip them yeu cau score ≥ san enter trade (cfg.minScore) + phan bu this.
 *  0 = tat (dung correct san enter trade). Mac dinh +10: combo 66 diem is open
 *  trade new but KHONG du tu cach pha trade in progress open. Chinh runtime /ai. */
export const FLIP_SCORE_EXTRA = 10;

/** SL/TP DOC LAP VOI DON BAY — khoang cach SL/TP (theo % gia) nhan he so
 *  chuan hoa theo leverage to ROI-at-SL KHONG phinh theo don bay:
 *   off  = 1 (legacy — same khoang cach gia moi leverage, ROI-at-SL ~ lev)
 *   sqrt = √(ref/lev) — mem, giong cong thuc trailing 0.2.63
 *   lin  = ref/lev — doc lap hoan toan: ROI-at-SL = baseline moi leverage
 *  Chi THU HEP when lev > ref; lev ≤ ref giu nguyen (SL not noi exit outside
 *  cau truc ATR only because don bay low — rui ro only NHO HON baseline, not to
 *  hon). tpMode "manual" not nhan he so (user tu dat %), only an cap liq. */
export const TP_LEV_MODE = "off";
/** Leverage tham chieu — he so chuan hoa = 1 tai correct muc this (lin: lev 20
 *  ref 10 → SL/TP × 0.5). Nen dat bang leverage ban still chay. */
export const TP_LEV_REF = 10;
/** MUI AN TOAN THANH KHOAN — SL not bao gio dat xa hon x% quang duong toi
 *  gia thanh ly (100/lev %). 60 = SL dung o toi da 60% duong toi liq; ap cho
 *  MOI tpMode (ke ca manual — SL outside liq is config tu hoai). TP di theo to
 *  giu nguyen R:R. */
export const TP_LIQ_SAFE = 60;

// ── 4b2 · EV GATE + TRAN LO ROI (0.2.89) — tu audit book 08/11 (33 trade sach) ──
// So sach (after va 0.2.88) cho thay lo KHONG nam o toan nua that nam o cau truc:
// • LONG payoff 0.48 — TB win +8.49 ROI vs TB loss −17.76: TP hep hon SL
//   ~2.2 lan voi WR 47% is ky vong am chac chan each trade ~−5.4 ROI;
// • top 5 lo nang most deu don ×20 — OP −60 ROI still hop le theo mui
//   TP_LIQ_SAFE=60 (SL 2.9% gia × 20). RISK_MAX_STAKE already block stake, but
//   ROI-at-SL then not yet has tran rieng.
// Hai knob doi xung voi tang 4e — ca hai giu nguyen R:R and chinh runtime:
/** TRAN LO ROI/LENH — ROI-at-SL (slPct × lev) not exceed tran; exceed then co
 *  SL+TP same he so (giu R:R, kieu mui thanh khoan). 20 = trade ×20 not dat
 *  SL outside 1% gia. 0 = tat. */
export const SL_ROI_MAX = 20;
/** EV GATE — ky vong ROI toi thieu tai loi enter compute tu prob/tp/sl CUA CHINH
 *  candidate: p×tp×lev − (1−p)×sl×lev − phi round-trip. Trade cau truc am
 *  (TP mong + SL day + prob not ganh noi) dead o cong, not doi book phan.
 *  ≤ −100 = tat. */
export const EV_GATE_MIN = 0;

// ── 4c2 · PHI GIAO DICH TRONG ROI (0.2.77) ──────────────────────────────────
// "add fees in trade for calculator ROI" — ROI of trade dry-run before nay is
// GROSS (bien dong gia × don bay) should moi thong ke tu hoa mat: flip −1.4%/trade
// nhin nhu "gan hoa" but thuc te each trade con an them phi round-trip. Binance
// USDT-M thu phi above NOTIONAL each lan enter/thoat → muc an enter ROI each ben
// = FEE_PCT × leverage (margin = notional/lev). Data 0.2.71: ~75 flip @ ×10
// ton ~1% ROI phi MOI trade only to di vong.

/** Phi giao dich MOI BEN (% notional) — taker chuan Binance USDT-M 0.05%
 *  (maker 0.02%; tra phi bang BNB −10%). Trade chot (tp/sl/trail/flip/manual)
 *  tru correct round-trip 2 ben: ×10 → 2 × 0.05 × 10 = −1.0% ROI/trade ke ca when
 *  gia dung im. ROI realised, net ROI, WR, equity chain, autopsy R, bai hoc
 *  xgb — all thanh so SAU PHI; prompt LLM Risk Officer also kem muc phi
 *  (fee_check + ROI tai SL/TP after phi, 0.2.78). 0 = tat (ve gross nhu before
 *  0.2.77). Chinh runtime nhom Flip / SL-TP above /ai. */
export const FEE_PCT = 0.05;

/** ROI % that PHI GIAO DICH an enter (0.2.77) — san thu phi above NOTIONAL each lan
 *  enter/thoat, margin = notional / leverage → each ben ton FEE_PCT% × lev (%
 *  ROI). sides: 1 = only phi entry (already tra luc open), 2 = round-trip entry+exit
 *  (correct muc mot trade CHOT must ganh). Vi du FEE_PCT 0.05 (taker USDT-M):
 *    ×10 → each ben −0.5% ROI, round-trip −1.0% — ke ca when gia dung im.
 *  FEE_PCT read runtime (pval) should chinh /ai an hieu luc trade chot ke tiep;
 *  0 or lev ≤ 0 → 0 (off). Pure theo (lev, sides) — not dung gia/entry.
 *  Song o ./params tu 0.2.78 (before that dinh nghia in autotrade.ts): llm.ts
 *  need CHINH cong thuc this cho prompt fee_check that not is import
 *  autotrade (autotrade already import llm → vong); autotrade re-export to
 *  engine/tg-msgs/route giu nguyen import — still "mot thuat toan, mot nguon". */
export function feeRoi(lev: number, sides = 2): number {
  const f = Number(pval("FEE_PCT", FEE_PCT));
  return f > 0 && lev > 0 ? f * lev * sides : 0;
}

// ── 4e · RISK ENVELOPE — tran exposure tuyet doi (0.2.79) ────────────────────
// Audit 04/11: leverage ×10 + stake 10% + dcaMax 2 ⇒ 1 trade ~100% von notional,
// DCA day ~300% — margin of vi the is quet only after ~3% gia nguoc chieu, and
// cu 4% nguoc chieu o ×10 is −40% ROI: bien mong bien thanh swing large. Hai tham
// so below is LOP VO BAO HIEM cau hinh (not must muc tieu giao dich): engine
// von DON VI THE — findFirst status "open" before when open, not bao gio chong
// vi the cheo — should exposure tong = stake × (1 + so bu DCA) × leverage of
// MOT vi the duy most; tran kep ca ba nhan tu that bat ke Auto panel dat gi.

/** TRAN DON BAY — leverage hieu dung of engine not bao gio exceed muc this.
 *  Kep tai load engine.json + each lan browser sync; vi the DANG MO giu nguyen
 *  leverage luc open (not change than phan trade between chung). 0 = tat. Mac dinh 5
 *  (audit khuyen nghi ×3-5: live sot nhieu binh thuong, phi bot nang — o ×10
 *  round-trip taker an ~1% ROI/trade only to di vong). Chinh runtime nhom
 *  Flip / SL-TP above /ai. */
export const RISK_MAX_LEV = HARD_MAX_LEV; // runtime cap; never above HARD_MAX_LEV (hard-limits.ts)
/** TRAN STAKE TONG — % von toi da MOT vi the is CAM (enter trade + moi bu DCA
 *  cong don): entry is kep down tran, trade DCA lam tong exceed tran is TU CHOI
 *  (SL lam viec — bu averaging-down o stake day is martingale). 0 = tat.
 *  Mac dinh 3 (audit: stake 2-3%/trade — thanh ly MOT vi the mat toi da 3% von).
 *  Muon chay dcaMax ≥ 1 thoai mai: ha stake ve ≤ tran/2 or noi tran this. */
export const RISK_MAX_STAKE = HARD_MAX_STAKE_PCT; // runtime cap; never above HARD_MAX_STAKE_PCT

/** Effective leverage cap = min(RISK_MAX_LEV, HARD_MAX_LEV). RISK_MAX_LEV 0/off
 *  no longer disables the cap: HARD_MAX_LEV (hard-limits.ts) always applies. */
export function levCap(): number {
  const cap = Number(pval("RISK_MAX_LEV", RISK_MAX_LEV));
  return Number.isFinite(cap) && cap >= 1 ? Math.min(cap, HARD_MAX_LEV) : HARD_MAX_LEV;
}
/** Effective stake cap = min(RISK_MAX_STAKE, HARD_MAX_STAKE_PCT). */
export function stakeCap(): number {
  const cap = Number(pval("RISK_MAX_STAKE", RISK_MAX_STAKE));
  return Number.isFinite(cap) && cap > 0 ? Math.min(cap, HARD_MAX_STAKE_PCT) : HARD_MAX_STAKE_PCT;
}
/** Leverage hieu dung = clamp(lev, 1, levCap()) — never above HARD_MAX_LEV. */
export function clampLev(lev: number): number {
  const n = Number(lev);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(levCap(), n);
}
/** Effective stake per entry = clamp(pct, 0.5, stakeCap()) — never above HARD_MAX_STAKE_PCT. */
export function clampStake(riskPct: number) {
  // L1 fix — MOT diem validate stake cho ca engine/flip/route.
  // Envelope chuan: [0.5 .. min(RISK_MAX_STAKE, HARD_MAX_STAKE_PCT)].
  const cap = stakeCap();
  const n = Number(riskPct);
  const v = Number.isFinite(n) ? Math.max(Math.min(0.5, cap), Math.min(cap, n)) : Math.min(0.5, cap);
  if (v !== riskPct) console.warn(`[risk] clampStake ${riskPct}% -> ${v}% (envelope 0.5-${cap}%)`);
  return v;
}
/** Bu DCA has is phep not — tong stake (already cam + bu new) must nam in
 *  stakeCap() (<= HARD_MAX_STAKE_PCT). eps chong wrong so dau phay dong when tong == tran. */
export function allowDcaAdd(curStake: number, addStake: number): boolean {
  const cap = stakeCap();
  return !(curStake + addStake > cap + 1e-9);
}

// ── 4c · WYCKOFF GATE (0.2.96) — cong cau truc cho trade LONG book B ───────────
// Port DUNG phan already walk-forward verify above klines ngay crypto (07/11/2026,
// ~19 symbol × 2.7 nam — scripts/verify-wyckoff-crypto.py):
//   Gate Spring|SOS + breadth≥50 → +3.87%/58.7% vs baseline chop −0.14%/45.6%;
//   SOS only has edge when regime RISK_ON (+7.10%/65.2% vs −1.77%/28.6%).
// So B SHORT not dung; only LONG must qua cong. Chi tiet in wyckoff-gate.ts.

/** On cong Wyckoff cho LONG (false = hanh vi 0.2.95). */
export const WYCKOFF_GATE = true;
/** So klines NGAY of zone range (ban verify dung 90). */
export const WY_RANGE_LOOKBACK = 60;
/** Width range hop le toi thieu (% tu bottom toi dinh). */
export const WY_RANGE_MIN_W = 3;
/** Width range hop le toi da (%). Verify: 45. */
export const WY_RANGE_MAX_W = 60;
/** Drift toi da in zone (% |dau–cuoi zone|). Verify: 18. */
export const WY_DRIFT_MAX = 25;
/** Spring: vol klines cuoi ≥ ×trung binh 5 klines before. */
export const WY_SPRING_VOL = 1.3;
/** SOS: klines ngay cuoi close ≥ +this % so voi klines before (khung NGAY — not ha
 *  down klines 15m, verify only has edge above klines ngay). */
export const WY_SOS_PCT = 6;
/** SOS: vol klines cuoi ≥ ×trung binh 20 klines. */
export const WY_SOS_VOL = 3;
/** Breadth toi thieu (% symbol universe has close ngay ≥ MA20) to LONG. */
export const WY_BREADTH_MIN = 50;
/** Veto LONG when klines ngay cuoi thung dinh range roi close lai below dinh (L5). */
export const WY_UPTHRUST_VETO = true;
/** TTL cache breadth (ms) — each lan quet breadth fetch 1d×25 klines/symbol. */
export const WY_BREADTH_TTL_MS = 30 * 60_000;

// ── 4c′ · WYCKOFF GOC — PHEU 5 LOP SO C (0.2.97) ────────────────────────────
// Port 1-1 FunnelConfig (YoungCan-Wang/WyckoffTradingAgent core/wyckoff_engine.py)
// up crypto USDT-M. Ten key WYC_* to KHAC han bo WY_* of cong book B (4c):
// cong book B only dung phan already verify; book C dung DAY DU funnel goc theo thong so
// production of repo goc (LPS + Compression goc to OFF → port giu nguyen OFF).
// Thich nghi crypto (write ro tung cho in wyckoff-engine.ts):
//   · L1 "market cap / gia tri giao dich" → quote volume 20 ngay (USDT)
//   · L3 "top-5 nganh hot" → breadth regime RISK_ON (crypto not has nganh)
//   · L5 them thoat breadth RISK_OFF (verify 07/11: SOS RISK_OFF −1.77%)

/** On book C — funnel Wyckoff goc (false = not quet, not enter trade new; vi the
 *  in progress open still is quan ly exit binh thuong). */
export const WYC_C_ON = true;
/** L1 — quote volume trung binh 20 ngay ngay toi thieu (USDT). Goc:
 *  min_avg_amount_wan = 4000 (40M CNY) — crypto dung 5M USDT. */
export const WYC_L1_QUOTE_VOL = 5_000_000;
/** L2 — markup: MA50 > MA200 giu lien tuc ≥ N ngay (markup_ma_crossover_confirm_days). */
export const WYC_MARKUP_CONFIRM_DAYS = 5;
/** L2 — goc MA50 toi thieu %/5 ngay (markup_ma_angle_min). */
export const WYC_MA50_ANGLE_MIN = 2.0;
/** L2 — bias200 toi da cho entry markup % (global_entry_max_bias_200). */
export const WYC_BIAS200_MAX = 25.0;
/** L2 — RPS50 toi thieu (rps_fast_min). */
export const WYC_RPS50_MIN = 65.0;
/** L2 — RPS120 toi thieu (rps_slow_min). */
export const WYC_RPS120_MIN = 70.0;
/** L2 — bypass: RPS120 ≥ this → RPS50 only need ≥ 50 (rps_slow_strong_bypass). */
export const WYC_RPS120_STRONG = 80.0;
/** L3 — breadth toi thieu to coi thi truong "cong huong" (RISK_ON). */
export const WYC_BREADTH_MIN = 50.0;
/** L4 Spring — cua book support (klines ngay, spring_support_window). */
export const WYC_SPRING_WINDOW = 60;
/** L4 Spring — vol klines cuoi ≥ ×trung binh 4 klines before (spring_vol_ratio). */
export const WYC_SPRING_VOL = 1.3;
/** L4 Spring — vol(so tien thu hoi) / vol(so tien tham do) ≥ (spring_vol_expand_ratio). */
export const WYC_SPRING_EXPAND = 1.15;
/** L4 Spring — range zone toi da % (spring_tr_max_range_pct) — san dong theo ATR
 *  ×4, toi thieu 30, toi da 60 nhu goc. */
export const WYC_SPRING_TR_MAX = 30.0;
/** L4 Spring — drift toi da % (spring_tr_max_drift_pct). */
export const WYC_SPRING_TR_DRIFT = 12.0;
/** L4 SOS — % increase klines ngay toi thieu (sos_pct_min). */
export const WYC_SOS_PCT = 6.0;
/** L4 SOS — vol ratio toi thieu vs 20 klines (sos_vol_ratio). */
export const WYC_SOS_VOL = 3.0;
/** L4 SOS — cua book breakout ngay (sos_breakout_window). */
export const WYC_SOS_BREAKOUT = 60;
/** L4 SOS — dung wrong breakout (sos_breakout_tolerance, 0.01 = 1%). */
export const WYC_SOS_TOL = 0.01;
/** L4 SOS — quantile volume (sos_vol_quantile above cua book 60). */
export const WYC_SOS_VOL_Q = 0.95;
/** L4 EVR — vol ratio (evr_vol_ratio). */
export const WYC_EVR_VOL = 1.8;
/** L4 EVR — bien do "lao not thanh cong" toi da ±% (evr_max_drop/rise). */
export const WYC_EVR_MOVE = 2.0;
/** L4 TrendPullback — cua book (trend_pb_lookback). */
export const WYC_TP_LOOKBACK = 10;
/** L4 TrendPullback — pullback min/max % (trend_pb_min/max_pullback_pct). */
export const WYC_TP_MIN = 5.0;
export const WYC_TP_MAX = 20.0;
/** L4 TrendPullback — vol thu hep toi da (trend_pb_vol_shrink_ratio). */
export const WYC_TP_VOL = 0.6;
/** L5 — stop von: below day吸筹 them % (exit_stop_loss_pct = −7). */
export const WYC_EXIT_SL_PCT = 7.0;
/** L5 — trailing bat when gia ≥ bottom × (1 + exit_trailing_active_pct/100 = 15%). */
export const WYC_TRAIL_ACT = 15.0;
/** L5 — trailing stop = dinh 60n × (1 − exit_trailing_drawdown_pct/100 = 10%). */
export const WYC_TRAIL_DD = 10.0;
/** L5 — need N ngay close below stop new thoat (exit_confirm_days); tham hut ≥5%
 *  below stop thoat NGAY (deep breach). */
export const WYC_EXIT_CONFIRM = 2;
/** L5 — ngay nao vol < ×(exit_vol_confirm_ratio) of ref 20n coi is RUA CHUONG
 *  (not compute enter confirm thoat). */
export const WYC_EXIT_VOL_WASH = 0.8;
/** L5 — Upthrust: breakout toi thieu % above resistance (dist_upthrust_breakout_pct). */
export const WYC_UT_BREAK = 1.0;
/** L5 — Upthrust: close lai below resistance toi thieu % (dist_upthrust_close_back_pct). */
export const WYC_UT_BACK = 0.3;
/** L5 — Upthrust: rau above ≥ ×(dist_upthrust_upper_shadow_ratio) bien ngay. */
export const WYC_UT_SHADOW = 0.35;
/** L5 — Upthrust: vol ≥ ×(dist_upthrust_vol_ratio) 20n before. */
export const WYC_UT_VOL = 1.5;
/** L5 — Upthrust only dem when bias200 ≥ % this (dist_upthrust_min_bias_200_pct). */
export const WYC_UT_BIAS = 15.0;
/** L5 — Distribution: bias200 ≥ % this + N ngay vol < 50% ref 60n → thoat
 *  (dist_high_threshold_pct / dist_confirm_days / dist_vol_dry_ratio 0.5). */
export const WYC_DIST_BIAS = 30.0;
export const WYC_DIST_CONFIRM = 3;
/** Nhip quet book C (ms) — klines ngay should 20 phut is du nhay voi ngay new close. */
export const WYC_TICK_MS = 20 * 60_000;
/** Stake book C each trade (% von chuoi book C) — nhu book A. */
export const WYC_STAKE_PCT = 10;
/** Leverage book C — goc Wyckoff is spot co phieu → lev 1. */
export const WYC_LEV = 1;

// ── 4d · SELF-IMPROVE FALLBACK — bu chot methodId reset (0.2.75) ───────────
// methodId is hash of TOAN BO chinh sach (sc|auc|acc|r|x|tp|sl|tpct|atr|tf|fl|wh)
// → MOI thay change knob (user chinh tay, agent tu +2 minScore, change tpMode 0.2.74)
// duc methodId MOI, bo dem mau of method active ve 0 and agent 6h ngu correct luc
// von in progress chay mau — LLM stats-dive must "de xuat thu cong" viec chinh agent
// sinh exit to lam. Cua book gan (30 closed trade new most, qua moi methodId) is
// quyen BO CHI DE SIET (minScore +2 / minAcc +1 / ha risk bac thang) when du n
// and expectancy < 0. KHONG BAO GIO restore risk qua fallback — noi long must
// chung minh below CHINH method in progress chay (method-pure).

/** Nguong n toi thieu of cua book gan to fallback has hieu luc. 0 = tat (only
 *  method-pure nhu before 0.2.75). Mac dinh 15 = correct MIN_N_TIGHTEN — same do
 *  chac chan toi thieu agent still yeu cau when do method-pure. Chinh runtime
 *  nhom "Champion–challenger" above /ai. */
export const AGENT_FALLBACK_N = 15;

// ── 5 · ENGINE CADENCE — nhip quet of vong auto ────────────────────────────

/** Metronome 5 phut tai dung snapshot scan new hon 4.5 phut (not quet lai). */
export const SCAN_FRESH_MS = 4.5 * 60_000;
/** Vong cycle tu quet lai when snapshot gia hon 30 phut. */
export const SCAN_TTL = 30 * 60_000;
/** Cache ticker 24h — 30s is du fresh cho volume + gia close trade. */
export const TICKERS_TTL = 30_000;

// ── 5b · LIVE CHART — gia realtime kieu san (SSE + websocket Binance) ────────
// /api/stream open MOT luong SSE cho each tab: server bam websocket kline of
// Binance futures (fstream) and day phan duoi klines ve browser ~1 lan/giay; Node
// not has WebSocket (18/20 old) then tu roi ve REST poll. Client also nap de
// toan bo klines dinh ky to va lich su (cua book 500 klines truot deu).

/** Nhip gop tin websocket roi day ve client — 1s is "realtime" mat thuong
 *  above khung ≥1m, dong thoi giu so lan recompute engine above mobile o muc lanh. */
export const LIVE_FLUSH_MS = 1_000;
/** Nhip REST poll when server not noi is websocket voi Binance. */
export const LIVE_POLL_MS = 2_500;
/** Refresh ticker 24h (gia + % change + H/L + vol) cho header chart in progress open. */
export const LIVE_TICKER_MS = 60_000;
/** Heartbeat comment giu ket noi SSE xuyen qua cloudflared/proxy (15s < moi idle timeout pho bien). */
export const LIVE_HEARTBEAT_MS = 15_000;
/** Tuoi tho toi da mot luong SSE — close cho client tu noi lai (EventSource
 *  reconnect san), tranh don ket noi zombie after when pm2/cloudflared flip. */
export const LIVE_MAX_AGE_MS = 30 * 60_000;
/** Client nap de toan bo klines ( va lich su + toast diff) after each khoang this. */
export const LIVE_REPAIR_MS = 90_000;
/** Canh giac websocket cam: already thay du lieu roi but too lau not nhan tin
 *  kline nao → close to reconnect (het 2 lan thu → ha down poll). */
export const LIVE_WS_STALE_MS = 60_000;
/** Probe luc new noi: 10s that not yet thay MOT message kline nao (mang/proxy cho
 *  handshake but block frame du lieu — gap o sandbox/VPS ISP) → ha poll ngay,
 *  do to chart dung im ca phut dau. Pair hiem von im lau also chang why: poll
 *  2.5s duong REST still live day du, only is not sub-giay. */
export const LIVE_WS_PROBE_MS = 10_000;

// ── 6 · TRAIN / PROB — finetune to Prob tong increase ─────────────────────────────
// Cac tham so anh huong TRUC TIEP toi Prob/confidence:
//  • LESSON_WEIGHT ↑  → model "nho" cac closed trade ro hon → Prob quyet doan
//    hon above pattern tung win/loss (but too to → overfit lich su ngan).
//  • NOISE_BAND ↑     → only con tin hieu quyet doan is trade/dang (Prob tong
//    trung binh CAO hon because coin-flip is loai khoi ca entry lan phieu bau
//    confluence); ↓ → enter trade many hon but lan nhieu.
//  • MAX_DIFFICULTY ↑ → nhiem vu train kho dan (horizon xa hon, dead-zone rong
//    hon) → accuracy/Prob nghiem ngat hon. Dung exceed ~20: sample too few.
// (cac buoc noi bo of thang difficulty — HORIZON_STEP/CAP, MARGIN_STEP/CAP —
//  is thiet ke thuat toan, nam canh cho dung in xgb.ts.)
/** Tang difficulty toi da of train increase dan (reach max is dung siet). */
export const MAX_DIFFICULTY = 12;
/** Khu nhieu XGBoost — prob in 0.5 ± NOISE_BAND is coin-flip: auto not
 *  open, DCA not bu, confluence skip phieu trang (logit 0.5 = 0). 0 = tat. */
export const NOISE_BAND = 0.06;
/** Moi trade that close is lap lai 8 lan in TRAIN split (val split giu thuan
 *  kline) — model hoc tu chinh track record of minh. */
export const LESSON_WEIGHT = 2;

// ── 6b · BOOSTER HYPERPARAMETERS — champion–challenger finetune ──────────────
// Moi lan train, engine chay QUA TAT CA ung vien below here above same mot split
// train/val and same seed (RNG may man giu hang — different nhau only hyper), roi giu
// bo win theo AUC out-of-sample (hoa → logloss low hon). Day is "finetune
// to increase Prob" correct nghia: each combo tu tim hyper hop voi du lieu of no thay
// because dung chung mot bo cung cho toan universe. Winner is luu enter finetuneRun
// (cot params JSON) to after this nhin lai combo nao hop hyper nao.

export interface XgbParams {
  trees: number;
  lr: number;
  depth: number;
  lambda: number;
  rowSub: number;
  colSub: number;
  minChild: number;
  bins: number;
}

/** Bo goc — moc so sanh, luon has mat in grid. */
export const XGB_BASE: XgbParams = {
  trees: 120,
  lr: 0.1,
  depth: 3,
  lambda: 1,
  rowSub: 0.85,
  colSub: 0.85,
  minChild: 8,
  bins: 32,
};

/** Ung vien thu dau. Giu `trees` + `bins` nguyen o moi ung vien → chi phi
 *  train only increase theo so ung vien (≈ each ung vien 1× base), quantisation
 *  giong nhau should different biet thuan is hyper. Add ung vien = them 1 dong patch.
 *  Off han grid: TUNE_GRID = false (train correct 1 bo base nhu old). */
export const XGB_GRID: { name: string; patch: Partial<XgbParams> }[] = [
  { name: "base", patch: {} }, // bo goc — moc
  { name: "deep", patch: { depth: 4, lr: 0.08 } }, // cay sau hon — bat tuong tac, lr bu down
  { name: "smooth", patch: { lr: 0.05, lambda: 3, minChild: 16 } }, // siet manh — prob muot, few nhay theo nhieu
  { name: "stumps", patch: { depth: 2, lr: 0.12, minChild: 12 } }, // cay coi — tin hieu tho but chac
];
export const TUNE_GRID = true;

/** Bo hyper DANG HIEU LUC = XGB_BASE + override runtime (panel tham so /ai).
 *  Goi NGAY tai cho train (not cache module-level) should chinh panel xong,
 *  lan retrain ke tiep dung ngay gia tri new — not need restart. Grid ung
 *  vien still patch DE up base nhu old (patch > override > mac dinh). */
export function xgbBase(): XgbParams {
  return {
    trees: pval("XGB_TREES", XGB_BASE.trees),
    lr: pval("XGB_LR", XGB_BASE.lr),
    depth: pval("XGB_DEPTH", XGB_BASE.depth),
    lambda: pval("XGB_LAMBDA", XGB_BASE.lambda),
    rowSub: pval("XGB_ROWSUB", XGB_BASE.rowSub),
    colSub: pval("XGB_COLSUB", XGB_BASE.colSub),
    minChild: pval("XGB_MINCHILD", XGB_BASE.minChild),
    bins: pval("XGB_BINS", XGB_BASE.bins),
  };
}

// ── 6c · CALIBRATION — prob sat thuc te before when thanh confidence/score ────
// Van de that (31/10): XGBoost not is calibrate — 120 cay × lr 0.1 day prob
// exit xa 0.5, LESSON_WEIGHT khuech dai them, should model AUC 0.74 / ACC 67% lai
// noi "85.7% gia decrease". Neu prob trung thuc then ti le win of nhom prob
// 80%+ must QUANH 80% — thuc te val only cho ~55–65%. Score has thanh phan
// confidence × 15 should prob phong keo score phong theo (ARB: ~10.7/51.3 diem).
//
// Cach va: after when chon winner, fit Platt scaling p_cal = σ(a·logit(p) + b)
// above CHINH val split (out-of-sample, 2 tham so — not lo overfit) roi ap
// up probNow before when compute confidence/bias/score. AUC/ACC/logloss KHONG
// change (a>0 is bien change don dieu — gate champion–challenger still so is).
// Nhom 6b chon model GIOI RANK; nhom this lam prob SAT THUC TE — hai viec different
// nhau and need ca hai.

/** On calibration — tat then probNow ve prob tho nhu old. */
export const CALIBRATE = true;
/** So mau val toi thieu to fit Platt — few hon then giu prob tho (2 tham so
 *  still need du diem; val 25% of dataset thuong ≥ 80 should hiem when cham). */
export const PLATT_MIN_VAL = 40;

// ── 7 · CHAMPION + CONFLUENCE — chat luong enter trade & Prob tong ──────────────

/** Vo hieu champion: retrain new kem hon champion too 0.02 AUC is coi nhu
 *  thoai hoa — combo regressed not is trade. */
export const REGRESS_EPS = 0.02;
/** Can "gan cham SL/TP" — 0.7 = con 30% quang toi muc is "sat". */
export const NEAR_FRAC = 0.7;

// Confluence pooling (log-odds/Naive-Bayes) — Prob tong doi up when da khung
// dong thuan, xa ve NEUTRAL when lech:
//  • SIBLING_DISCOUNT ↑ (0.5 → ~0.7) → phieu khung different has trong so high hon →
//    Prob tong increase manh hon when dong thuan, NHUNG khung correlate should cang
//    gan 1 cang de "dem doi" mot cu move duy most. Giu 0.5 tru when has du lieu.
//  • PROB_CAP — tran/san after ghep: phieu correlate not is bien Prob thanh
//    tuyet doi (0.95 = chot toi da 90% confidence).
export const SIBLING_DISCOUNT = 0.5;
export const PROB_CAP = 0.95;
/** Trong so thanh phan "tin cay" in scoreFrom — tham so hoa tu hang 15 cung
 *  (31/10) to ha fast when nghi prob phong. Voi calibration §6c bat, prob already
 *  trung thuc should 15 is muc can bang hop ly; tat calibration then can nhac ha. */
export const CONF_W = 40;

// ── 7b · COMBO MEMORY + CHAMPION CONG BANG + STAKE THEO TIN CAY (0.2.86) ─────
// Ba vong phan hoi lam "train/xgb TAC DUNG enter trade ke tiep" and dung chay mau:
//
//  • COMBO MEMORY — metrics train (AUC/ACC) not do is hieu qua LIVE; book
//    dry-run new is su that. Combo loss streak dai / net ROI gan most too am
//    is tam loai khoi vong chon trade (mot dang tu hoc khep kin).
//  • CHAMP_WINDOW — champion old is best-ever SUOT DOI: mot lan train "trung
//    so" (ke ca train tay difficulty high, thang AUC different) nang thanh ngang vinh
//    vien → moi lan quet after is gan regressed → combo KHONG BAO GIO is trade
//    lai ("train con has hai"). Champion new = dinh in N lan chay gan NHAT
//    and CHI dem run difficulty 0 (quet so quet — same thang do, cong bang).
//  • RISK_TIER — stake phan thuong do tin cay: reach nguong manh new is dung
//    tran stake of panel; below that stake ha ve muc nen (decrease rui ro nhung tin
//    hieu "vua du gate").

/** Streak lo lien tiep of combo (theo book dry-run) is TAM LOAI khoi vong chon
 *  trade — combo in progress "not hop che do" then do not nhet trade new enter. 0 = tat. */
export const MEM_LOSE_STREAK = 4;
/** Net ROI (tong %) of MEM_LOOKBACK closed trade GAN NHAT same combo below muc
 *  this also is tam loai — streak bat is chuoi loss deu, floor bat is chuoi
 *  lo to le te. 0 = tat. */
export const MEM_NET_FLOOR = -12;
/** Cua book trade gan most dung cho MEM_NET_FLOOR (each combo). */
export const MEM_LOOKBACK = 8;
/** Champion = dinh AUC in N lan chay GAN NHAT each combo (only run difficulty
 *  0 — quet so quet). 0 = legacy all-time (so moi run tu before toi nay). */
export const CHAMP_WINDOW = 20;
/** Stake tier — score ≥ minScore + RISK_TIER_SCORE new is dung tran stake
 *  panel (cfg.riskPct after kep RISK_MAX_STAKE); below that stake ha ve RISK_TIER_MIN
 *  (still ≤ cfg.riskPct — not bao gio dat large hon y user). 0 = tat (stake phang). */
export const RISK_TIER_SCORE = 15;
/** Muc stake nen cho tin hieu "vua du gate" (% von). */
export const RISK_TIER_MIN = 5;

// ── 8 · LLM RISK OFFICER — check rui ro im lang before when enter trade ────────

// 0.6.1 — CONFIRMED: the api-pool is an INDEPENDENT LiteLLM proxy on this host
// (localhost:8888, model alias "pool-chat"), per owner 05/12. The 04/12 outage
// was NOT caused by the endpoint itself; keep f350de9's values as default and
// rely on the loopback twin (llm-pool.ts — primary tried first, then the other
// loopback address) so the gate survives either bind address. ENV LLM_URL /
// cfg.llmUrl (panel /ai) still win over this default.
export const LLM_URL_DEFAULT = "http://localhost:8888";
export const LLM_MODEL_DEFAULT = "pool-chat";
/** Ngan sach cho mot lan goi LLM background (autopsy/evolution).
 *  Mac dinh 600s (0.2.91 — increase tu 300s theo log that: model 9B think-mode above
 *  CPU only ~12-13 t/s, mot luot think dai + verdict has the an 2-3 phut, schema
 *  retry nua is gap doi — 300s old de cat before when kip tra loi. LLM chay NEN
 *  (the LLM pool different may/quy trinh, engine only cho when not has trade open) should
 *  slow not why, only need tra loi DUNG.
 *  Entry verdicts use a separate hard 10-second budget in llm.ts.
 *  Override for background jobs is bang env LLM_TIMEOUT_MS (ms, toi thieu 10s, toi da 10 phut)
 *  — change env xong must `pm2 restart elliott --update-env` because standalone only
 *  read env luc boot; or chinh LLM_TIMEOUT_MS ngay panel /ai (runtime). */
export const LLM_TIMEOUT_MS = (() => {
  const n = Number(process.env.LLM_TIMEOUT_MS);
  if (Number.isFinite(n) && n >= 10_000) return Math.min(Math.floor(n), 600_000);
  return 600_000;
})();
/** Giai phau trade (autopsy) — LLM phan tich chuyen sau trade DA DONG (ca win lan loss) roi
 *  luu bai hoc enter DB, nap lai enter prompt duyet cac trade after. Off = engine only
 *  duyet/rui ro nhu 0.2.27, not sinh bai hoc new (bai hoc old still is nap). */
export const AUTOPSY_ON = true;
/** Backfill autopsy — each 6h phan tich bo sung toi da vai closed trade con thieu autopsy
 *  (closed trade correct luc LLM dead tung is skip luot VINH VIEN — 0.2.33 them vong
 *  eventually-consistent; luot dau chay ngay tick dau tien after boot). */
export const AUTOPSY_BACKFILL_MS = 6 * 3_600_000;
/** Keep the risk officer fail-closed: no provider response is never permission to enter. */
export const LLM_FAIL_CLOSED = true;

// ── 9 · RUNTIME OVERRIDE — chinh tham so ngay panel, not need deploy ────────
// "hay open setting o panel" — mot tap tham so an toan is chon to chinh runtime
// (xem params-store.ts — server-only). Server hydrate gia tri override enter
// globalThis.__elliotParams luc boot and each lan luu; pval() read tu globalThis
// should KHONG dung fs/crypto → dung is ca in file client graph (autotrade,
// xgb, bcast-gate…). Tren client globalThis.__elliotParams luon undefined →
// pval() tra ve mac dinh — correct ngu nghia: client only hien thi, engine (server)
// new is noi chay voi gia tri override.

export function pval<T>(key: string, def: T): T {
  try {
    const m = (globalThis as { __elliotParams?: Record<string, unknown> }).__elliotParams;
    const v = m?.[key];
    if (v === undefined || v === null) return def;
    if (typeof def === "number") {
      const n = Number(v);
      return (Number.isFinite(n) ? n : def) as unknown as T;
    }
    if (typeof def === "boolean") return (Boolean(v) as unknown as T);
    return v as T;
  } catch {
    return def;
  }
}

// ── 10 · TUNE-2 "NANG CAP CAP 2" (0.3.0) — correct 2 nhom num: RR + quality floor ─
// Cap 2 = bac tinh chinh NHE: only dung ti le lai/lo (RR) and san chat luong tin
// hieu of BA book dry-run, KHONG dung stake/don bay/logic engine. Moi book mot cap:
//
//   book A Vulcan  — RR leg  = VUL_ATR_STOP_MULT (stop = entry ∓ mult×ATR; nhanh
//                             thuong is ROI ladder/trailing goc — co dinh)
//                  floor   = VUL_VOL_FACTOR  (volume ≥ volMA20 × factor — loc
//                             breakout not has dong tien)
//   book B Elliott — RR leg  = RR_TP_RATIO (dyn: TP = SL × ratio; TRUOC DAY cung
//                             1.4 in dynLevelsAtEntry — gio thanh tham so)
//                  floor   = bo ba minScore/minAuc/minAcc of Auto panel (cfg)
//   book C Wyckoff — RR leg  = WYC_EXIT_SL_PCT (stop cau truc −x% day吸筹; nhanh
//                             thuong trailing goc — co dinh)
//                  floor   = WYC_RPS50_MIN / WYC_RPS120_MIN (san do manh tuong
//                             doi of coin in universe)
//
// Tat ca deu pval() → override runtime (de xuat cap 2 AP bang setOverride, hieu
// luc tick ke tiep). RR sua leg RUI RO (A/C) because nhanh thuong of A/C is cau
// truc chien luoc goc; book B dyn nguoc lai sua leg THUONG (ratio) because SL already do
// dong theo ATR/heat/vol tai entry.

/** So B — TP = SL × ratio in tpMode "dyn"/"auto" (mac dinh giu nguyen 1.4
 *  nhu ban cung before 0.3.0). Chinh runtime nhom Flip / SL-TP above /ai. */
export const RR_TP_RATIO = 2.5;
/** So A — stop = entry ∓ mult×ATR (VulcanDefaults.atrStopMult 2.0). */
export const VUL_ATR_STOP_MULT = 1.0;
/** So A — volume must ≥ volMA20 × factor to coi breakout has dong tien (1.5). */
export const VUL_VOL_FACTOR = 2.0;