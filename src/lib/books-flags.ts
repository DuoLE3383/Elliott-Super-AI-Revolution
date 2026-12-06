// ─── books-flags — co BAT/TAT tung book chien luoc (0.2.97) ────────────────────
// Chia se between engine.ts (viet, persist engine.json) ↔ vulcan-engine.ts /
// wyckoff-engine.ts (read in tick). Module small doc lap to not tao vong
// import. Mac dinh: A and C deu BAT (book B di theo cfg.on nhu old).
//
// Off book only NGAN LENH MOI — vi the in progress open still is quan ly exit binh thuong
// (not "tat may skip roi" trade between chung). On lai → tick ke tiep quet entry.

interface BooksFlags {
  a: boolean; // book A — Vulcan/Donchian
  c: boolean; // book C — Wyckoff goc
  d: boolean; // book D — Liquid (SHORT distribution)
}

const g = globalThis as { __elliotBooks?: BooksFlags };

function ensure(): BooksFlags {
  if (!g.__elliotBooks) g.__elliotBooks = { a: true, c: true, d: true };
  return g.__elliotBooks;
}

export function setBooksFlags(patch: Partial<BooksFlags>): void {
  const cur = ensure();
  if (typeof patch.a === "boolean") cur.a = patch.a;
  if (typeof patch.c === "boolean") cur.c = patch.c;
  if (typeof patch.d === "boolean") cur.d = patch.d;
}

export function getBooksFlags(): BooksFlags {
  return { ...ensure() };
}

/** So A in progress bat not — false = tick only quan ly exit, not open new. */
export function bookAOn(): boolean {
  return ensure().a;
}

/** So C in progress bat not — false = tick only quan ly exit, not quet entry. */
export function bookCOn(): boolean {
  return ensure().c;
}

/** So D in progress bat not — false = engine D chi quan ly exit, not quet entry. */
export function bookDOn(): boolean {
  return ensure().d;
}
