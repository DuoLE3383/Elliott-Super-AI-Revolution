#!/usr/bin/env python3
# patch_stopall.py - STOP ALL that su: khong bi hoi sinh + stop ca book D (+ FLASH)
# Bug 1 - B van ON sau STOP ALL: /ai (mount + moi 60s) va AutoPanel (mount +
#   moi thay doi) POST sync kem full cfg tu localStorage, trong do co
#   on:true stale -> engine B bat lai sau khi STOP ALL. Fix: /api/engine sync
#   BO QUA on trong cfg object; chi nhan on TUYEN MINH o top-level body
#   (do /auto setAll va nut toggle B gui). Tab ambient khong con hoi sinh B.
# Bug 2 - STOP ALL khong stop D: BooksFlags chi co {a, c}, engine D (Liquid)
#   chay vo dieu kien. Fix: them co d vao books-flags, gate mo lenh moi cua
#   engine D (exit van chay), STOP ALL gui books {a,c,d}, card D stop duoc.
# Them: STOP ALL cung tat FLASH (POST /api/flash {on:false}) — an toan truoc
#   khi bat LIVE. START ALL KHONG bat flash (chi explicit o /desk).
# Idempotent. Backup .bak_stopall.
import os, shutil, sys

def edit(path, pairs, marker, label):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    src = open(path, encoding="utf-8").read()
    if marker in src:
        print(f"da patch ({label}) - bo qua."); return
    for old, new in pairs:
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {label}] grep -nF {old[:60]!r} {path} (x{n})"); sys.exit(2)
        src = src.replace(old, new)
    bak = path + ".bak_stopall"
    if not os.path.exists(bak):
        shutil.copy2(path, bak); print(f"  backup: {bak}")
    open(path, "w", encoding="utf-8").write(src)
    print(f"+ sua {path} ({label})")

BF = os.path.join("src", "lib", "books-flags.ts")
LE = os.path.join("src", "lib", "liquid-engine.ts")
EN = os.path.join("src", "lib", "engine.ts")
RT = os.path.join("src", "app", "api", "engine", "route.ts")
PG = os.path.join("src", "app", "auto", "page.tsx")
SC = os.path.join("src", "components", "strategy-cards.tsx")
AP = os.path.join("src", "components", "auto-panel.tsx")

def main():
    edit(BF, [
        (r'''interface BooksFlags {
  a: boolean; // book A — Vulcan/Donchian
  c: boolean; // book C — Wyckoff goc
}''',
         r'''interface BooksFlags {
  a: boolean; // book A — Vulcan/Donchian
  c: boolean; // book C — Wyckoff goc
  d: boolean; // book D — Liquid (SHORT distribution)
}'''),
        ("  if (!g.__elliotBooks) g.__elliotBooks = { a: true, c: true };",
         "  if (!g.__elliotBooks) g.__elliotBooks = { a: true, c: true, d: true };"),
        (r'''  if (typeof patch.a === "boolean") cur.a = patch.a;
  if (typeof patch.c === "boolean") cur.c = patch.c;
}''',
         r'''  if (typeof patch.a === "boolean") cur.a = patch.a;
  if (typeof patch.c === "boolean") cur.c = patch.c;
  if (typeof patch.d === "boolean") cur.d = patch.d;
}'''),
        (r'''export function bookCOn(): boolean {
  return ensure().c;
}''',
         r'''export function bookCOn(): boolean {
  return ensure().c;
}

/** So D in progress bat not — false = engine D chi quan ly exit, not quet entry. */
export function bookDOn(): boolean {
  return ensure().d;
}'''),
    ], "bookDOn", "books-flags: them co D")

    edit(LE, [
        ('import { liquidationClampPnl } from "./liquidation";',
         'import { liquidationClampPnl } from "./liquidation";\nimport { bookDOn } from "./books-flags";'),
        (r'''    } catch {}
    let breadth: number | null = null;''',
         r'''    } catch {}
    if (!bookDOn()) {
      _liquidStatus = { state: "STANDBY", reason: "book D OFF - chi quan ly exit lenh mo", lastScan: new Date().toISOString() };
      return;
    }
    let breadth: number | null = null;'''),
    ], "bookDOn", "liquid-engine: gate book D")

    edit(EN, [
        (r'''  /** 0.2.97 — co bat/tat tung book chien luoc (book B di theo cfg.on nhu old).
   *  Off = not open trade MOI; vi the in progress open still is exit binh thuong. */
  books: { a: boolean; c: boolean };''',
         r'''  /** 0.2.97 — co bat/tat tung book chien luoc (book B di theo cfg.on nhu old).
   *  Off = not open trade MOI; vi the in progress open still is exit binh thuong. */
  books: { a: boolean; c: boolean; d: boolean };'''),
        ("      books: { a: true, c: true },",
         "      books: { a: true, c: true, d: true },"),
        ("    if (!p0.books) p0.books = { a: true, c: true };",
         "    if (!p0.books) p0.books = { a: true, c: true, d: true };"),
        ("        p.books = { a: raw.books.a !== false, c: raw.books.c !== false };",
         "        p.books = { a: raw.books.a !== false, c: raw.books.c !== false, d: raw.books.d !== false };"),
        (r'''  /** 0.2.97 — bat/tat book A / book C (book B theo cfg.on) */
  books?: { a?: boolean; c?: boolean };''',
         r'''  /** 0.2.97 — bat/tat book A / C / D (book B theo cfg.on) */
  books?: { a?: boolean; c?: boolean; d?: boolean };'''),
        (r'''  /** 0.2.97 — co chien luoc A/C + trang thai LIVE mirror */
  books: { a: boolean; c: boolean };''',
         r'''  /** 0.2.97 — co chien luoc A/C/D + trang thai LIVE mirror */
  books: { a: boolean; c: boolean; d: boolean };'''),
    ], "c: true, d: true", "engine: books +d")

    edit(RT, [
        (r'''      case "sync": {
        syncEngine({
          cfg: body.cfg as Partial<AutoConfig> | undefined,
          settings: body.settings as Partial<EngineSettings> | undefined,
          pairs: Array.isArray(body.pairs) ? (body.pairs as string[]) : undefined,
          leverage: typeof body.leverage === "number" ? body.leverage : undefined,
          books: body.books && typeof body.books === "object" ? (body.books as { a?: boolean; c?: boolean }) : undefined,
        });
        return NextResponse.json({ ok: true });
      }''',
         r'''      case "sync": {
        // STOP ALL khong bi tab ambient hoi sinh: `on` trong cfg object tu sync
        // thong thuong (AutoPanel mount/change, /ai 60s, dashboard) bi BO QUA —
        // chi chap nhan `on` tuyen minh o top-level body (setAll + toggle B).
        const cfgIn: Record<string, unknown> = body.cfg && typeof body.cfg === "object" ? { ...(body.cfg as Record<string, unknown>) } : {};
        delete cfgIn.on;
        if (typeof body.on === "boolean") cfgIn.on = body.on;
        syncEngine({
          cfg: Object.keys(cfgIn).length > 0 ? (cfgIn as Partial<AutoConfig>) : undefined,
          settings: body.settings as Partial<EngineSettings> | undefined,
          pairs: Array.isArray(body.pairs) ? (body.pairs as string[]) : undefined,
          leverage: typeof body.leverage === "number" ? body.leverage : undefined,
          books: body.books && typeof body.books === "object" ? (body.books as { a?: boolean; c?: boolean; d?: boolean }) : undefined,
        });
        return NextResponse.json({ ok: true });
      }'''),
    ], "delete cfgIn.on", "engine route: strip cfg.on")

    edit(PG, [
        ("  books?: { a: boolean; c: boolean };",
         "  books?: { a: boolean; c: boolean; d?: boolean };"),
        ("  const [books, setBooks] = useState<{ a: boolean; c: boolean }>({ a: true, c: true });",
         "  const [books, setBooks] = useState<{ a: boolean; c: boolean; d: boolean }>({ a: true, c: true, d: true });"),
        ("            if (j.books) setBooks({ a: j.books.a === true, c: j.books.c === true });",
         "            if (j.books) setBooks({ a: j.books.a === true, c: j.books.c === true, d: j.books.d === true });"),
        ("  const patchBooks = useCallback((patch: { a?: boolean; c?: boolean }) => {",
         "  const patchBooks = useCallback((patch: { a?: boolean; c?: boolean; d?: boolean }) => {"),
        (r'''  const patchCfg = useCallback((patch: Partial<AutoConfig>) => {
    interactedRef.current = true;
    setCfg((prev) => {
      const next = { ...prev, ...patch };
      saveAutoConfig(next);
      return next;
    });
  }, []);''',
         r'''  const patchCfg = useCallback((patch: Partial<AutoConfig>) => {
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
  }, []);'''),
        (r'''      patchBooks({ a: on, c: on });
      patchCfg({ on });
      try {
        const res = await fetch("/api/engine", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "sync", books: { a: on, c: on }, cfg: { on } }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch {
        pushToastRef.current({ kind: "error", text: t(langRef.current, "strat.syncFail") });
      }''',
         r'''      patchBooks({ a: on, c: on, d: on });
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
      }'''),
    ], "d: j.books.d === true", "auto page: setAll +d +on + flash off")

    edit(SC, [
        ("  books?: { a: boolean; c: boolean };",
         "  books?: { a: boolean; c: boolean; d?: boolean };"),
        ("  books: { a: boolean; c: boolean };",
         "  books: { a: boolean; c: boolean; d: boolean };"),
        ("    async (patch: { a?: boolean; c?: boolean }) => {",
         "    async (patch: { a?: boolean; c?: boolean; d?: boolean }) => {"),
    ], "d?: boolean", "strategy-cards: types +d")

    edit(AP, [
        (r'''  /** 0.2.97 — co chien luoc A/C (engine); sync payload also kem books */
  books: { a: boolean; c: boolean };''',
         r'''  /** 0.2.97 — co chien luoc A/C/D (engine); sync payload also kem books */
  books: { a: boolean; c: boolean; d: boolean };'''),
        ("  books?: { a: boolean; c: boolean };",
         "  books?: { a: boolean; c: boolean; d?: boolean };"),
    ], "A/C/D (engine)", "auto-panel: types +d")

    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
