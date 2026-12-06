// staking.ts - SINGLE LEDGER, 1 cuc stake. Scope-aware: "main" (vi dry-run chinh)
// hoac "flash" (vi flash rieng — rows DryRunState "flash"/"flash-settled", chi
// lenh AutoTrade methodId bat dau bang "flash"). Mac dinh "main" — code cu
// khong truyen scope van chay dung vi chinh (backward compatible, inert).
// B = Balance (von tong, khong doi khi mo) = Free + Locked
// S = Stake = S% x FREE (margin khoa vao lenh)  <- H1 fix: compute above Free, not above tong so du
// Free = wallet-settled hien tai (da tru stake cac lenh mo)
// Locked = sum stakeAmt lenh dang mo (mot dinh nghia duy nhat — H9)
// Mo: settleOpen(pct) -> B giu nguyen, Free -= S, Locked += S
// Dong: settleClose(S, pnlPct) -> exited = S + S x PnL%, Free += exited, Locked -= S, B' = Free + Locked
//
// H1 (audit 29/11/2026): before here S = B x pct/100 voi B = Free + Locked — stake
// compute above ca phan already khoa, Free is day enter am when many trade open. Gio S luon
// compute above Free should S <= Free tuyet doi; guard "het von" of engine (H1 nua hai)
// hoat dong lai nho getLockedMargin read correct stakeAmt.
// M5: cac duong DE TIEN (settleOpen/settleClose) read vi che do STRICT — error DB
// lan up caller thay because fallback 1000 im lang; duong hien thi still fallback.
import { bumpSettledWallet, readUnifiedSettled, sumOpenStakeAmt, type LedgerScope } from "./unified-balance";

// Free = wallet-settled hien tai (da tru stake cac lenh mo) — fallback 1000 only
// dung cho hien thi, KHONG dung in settle path (settleOpen/settleClose dung getFreeStrict).
export async function getFree(scope: LedgerScope = "main"): Promise<number> {
  const u = await readUnifiedSettled(scope).catch(() => null);
  return u?.balance ?? 1000;
}
// STRICT read cho cac path dung tien — M5: error DB must no exit, not stake above von bia.
async function getFreeStrict(scope: LedgerScope = "main"): Promise<number> {
  const u = await readUnifiedSettled(scope); // not catch — error lan up
  return u.balance;
}
// Locked = sum stakeAmt lenh open tren cac book cua scope — MOT dinh nghia duy nhat (H9),
// chuyen huong sang unified-balance.sumOpenStakeAmt (same nguon voi getLockedMargin).
export async function getLocked(scope: LedgerScope = "main"): Promise<number> {
  return sumOpenStakeAmt(scope).catch(() => 0);
}
// B = Free + Locked
export async function getBalance(scope: LedgerScope = "main"): Promise<number> {
  return Math.round(((await getFree(scope)) + (await getLocked(scope))) * 100) / 100;
}
// Alias cu: getWallet = Free (de code cu khong vo)
export async function getWallet(scope: LedgerScope = "main"): Promise<number> { return getFree(scope); }

export async function settleOpen(stakePct: number, scope: LedgerScope = "main"): Promise<{ B: number; S: number; Free: number; Locked: number }> {
  // H1 — S compute above FREE (tien con dung la), not above tong so du gom ca Locked.
  // pct <= 100 => S <= Free tuyet doi, Free khong the bi day enter am.
  const Free0 = await getFreeStrict(scope);
  const S = Math.round(Free0 * (stakePct / 100) * 100) / 100;
  if (S > 0) await bumpSettledWallet(-S, scope); // Free -= S, B khong doi — error DB lan up (H4/M5), caller hoan trade
  const Free = await getFree(scope);
  const Locked = await getLocked(scope);
  return { B: Math.round((Free + Locked) * 100) / 100, S, Free, Locked };
}

export async function settleClose(S: number, pnlPct: number, scope: LedgerScope = "main"): Promise<{ B: number; exited: number; Free: number; Locked: number }> {
  const exited = Math.round((S + S * (pnlPct / 100)) * 100) / 100;
  await bumpSettledWallet(exited, scope); // Free += exited, Locked giam theo DB (lenh da dong) — error lan up (H4)
  const Free = await getFree(scope);
  const Locked = await getLocked(scope);
  const B = Math.round((Free + Locked) * 100) / 100;
  return { B, exited, Free, Locked };
}

// Alias cu cho code dang goi stake/settle
export async function stake(pct: number, scope: LedgerScope = "main"): Promise<number> { return (await settleOpen(pct, scope)).S; }
export async function settle(stakeAmt: number, pnlPct: number, scope: LedgerScope = "main"): Promise<number> { return (await settleClose(stakeAmt, pnlPct, scope)).B; }
