"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";

const noopSubscribe = () => () => {};

const NOT_CONFIGURED_MSG =
  "Authentication is not configured on the server — the app is locked. Set AUTH_PASSWORD and a random AUTH_SECRET (32+ chars) in .env, then restart.";

export default function LoginPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  // FAIL CLOSED — proxy redirects here with ?error=auth_not_configured when auth env is missing.
  const notConfigured = useSyncExternalStore(
    noopSubscribe,
    () => new URLSearchParams(window.location.search).get("error") === "auth_not_configured",
    () => false,
  );
  const shownError = error || (notConfigured ? NOT_CONFIGURED_MSG : "");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (r.ok) {
        const raw = new URLSearchParams(window.location.search).get("next") || "/auto";
        const next = raw.startsWith("/") ? raw : "/auto";
        router.replace(next);
        router.refresh();
      } else {
        const d = await r.json().catch(() => ({}));
        setError(d.error === "auth_not_configured" ? NOT_CONFIGURED_MSG : String(d.error || "Dang nhap that bai"));
        setBusy(false);
      }
    } catch {
      setError("Khong goi duoc server");
      setBusy(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-[#05070d] font-mono text-zinc-200">
      <div className="crt-glow pointer-events-none fixed inset-0 z-0" aria-hidden="true" />
      <form
        onSubmit={submit}
        className="relative z-10 w-full max-w-sm rounded-xl border border-white/10 bg-black/70 p-6 backdrop-blur-sm"
      >
        <div className="mb-5 flex items-center gap-2">
          <span className="text-[10.5px] font-bold tracking-[0.22em] text-zinc-100">
            ELLIOT<span className="text-emerald-400">▌</span>
          </span>
          <span className="text-[9px] tracking-[0.28em] text-zinc-500">RESTRICTED ACCESS</span>
        </div>
        <label className="mb-1.5 block text-[10px] tracking-widest text-zinc-500" htmlFor="pw">
          MASTER PASSWORD
        </label>
        <input
          id="pw"
          type="password"
          value={password}
          autoFocus
          onChange={(e) => setPassword(e.target.value)}
          className="w-full rounded-md border border-white/15 bg-[#0a0f1a] px-3 py-2 text-[10.5px] text-zinc-100 outline-none focus:border-emerald-400/50"
          placeholder="••••••••"
        />
        {shownError && <p className="mt-2 text-xs text-rose-400">{shownError}</p>}
        <button
          type="submit"
          disabled={busy || !password}
          className="mt-4 w-full rounded-md border border-emerald-400/40 bg-emerald-400/10 py-2 text-xs font-bold tracking-widest text-emerald-300 hover:bg-emerald-400/20 disabled:opacity-40"
        >
          {busy ? "CHECKING…" : "UNLOCK"}
        </button>
      </form>
    </div>
  );
}
