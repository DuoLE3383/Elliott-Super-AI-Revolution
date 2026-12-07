"use client";

// ─── Stage — tram accordion gom noi dung (0.2.85) ────────────────────────────
// Yeu cau user: "/stats and /ai still dan trai too.. hay gom lai". Moi tram of
// pipeline = 1 HANG GON: dot trang thai + ten + vai so headline (aside) +
// chevron; bam new open toan bo metrics/charts/notes. Trang mac dinh thu gon →
// vua 1-2 man hinh thay because cuon dai.
//  - active: tram in progress suy dien/xu ly → dot ping + vien trai sang (khop node
//    PipeMap same mau — line dien do ve tram nao is thay ngay).
//  - flashing: vua is node tro toi → phat vong sang (chapter-flash).
//  - note ("Suy dien: …"): current in phan open — gop dong suy dien old of
//    Chapter 0.2.84 enter here, not con Card long Card.

import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

export type StageTone =
  | "cyan"
  | "sky"
  | "violet"
  | "amber"
  | "emerald"
  | "rose"
  | "orange"
  | "indigo"
  | "fuchsia"
  | "blue"
  | "teal"
  | "zinc";

const T: Record<StageTone, { dot: string; text: string; edge: string; edgeIdle: string }> = {
  cyan: { dot: "bg-cyan-400", text: "text-cyan-300", edge: "border-l-cyan-500/80", edgeIdle: "border-l-zinc-700/60" },
  sky: { dot: "bg-sky-400", text: "text-sky-300", edge: "border-l-sky-500/80", edgeIdle: "border-l-zinc-700/60" },
  violet: { dot: "bg-violet-400", text: "text-violet-300", edge: "border-l-violet-500/80", edgeIdle: "border-l-zinc-700/60" },
  amber: { dot: "bg-amber-400", text: "text-amber-300", edge: "border-l-amber-500/80", edgeIdle: "border-l-zinc-700/60" },
  emerald: { dot: "bg-emerald-400", text: "text-emerald-300", edge: "border-l-emerald-500/80", edgeIdle: "border-l-zinc-700/60" },
  rose: { dot: "bg-rose-400", text: "text-rose-300", edge: "border-l-rose-500/80", edgeIdle: "border-l-zinc-700/60" },
  orange: { dot: "bg-orange-400", text: "text-orange-300", edge: "border-l-orange-500/80", edgeIdle: "border-l-zinc-700/60" },
  indigo: { dot: "bg-indigo-400", text: "text-indigo-300", edge: "border-l-indigo-500/80", edgeIdle: "border-l-zinc-700/60" },
  fuchsia: { dot: "bg-fuchsia-400", text: "text-fuchsia-300", edge: "border-l-fuchsia-500/80", edgeIdle: "border-l-zinc-700/60" },
  blue: { dot: "bg-blue-400", text: "text-blue-300", edge: "border-l-blue-500/80", edgeIdle: "border-l-zinc-700/60" },
  teal: { dot: "bg-teal-400", text: "text-teal-300", edge: "border-l-teal-500/80", edgeIdle: "border-l-zinc-700/60" },
  zinc: { dot: "bg-zinc-400", text: "text-zinc-300", edge: "border-l-zinc-500/80", edgeIdle: "border-l-zinc-700/60" },
};

export function Stage({
  id,
  tone,
  icon,
  title,
  note,
  active,
  open,
  flashing,
  onToggle,
  aside,
  children,
}: {
  id: string;
  tone: StageTone;
  icon?: ReactNode;
  title: string;
  /** dong suy dien — current in phan open */
  note?: string;
  /** tram in progress xu ly → dot ping + vien sang */
  active?: boolean;
  open: boolean;
  /** vua is node PipeMap tro toi → phat vong sang */
  flashing?: boolean;
  onToggle: () => void;
  /** so headline / badge ben must hang */
  aside?: ReactNode;
  children: ReactNode;
}) {
  const c = T[tone];
  return (
    <section id={id} className={flashing ? "chapter-flash rounded-xl" : "rounded-xl"}>
      <div
        className={`overflow-hidden rounded-xl border border-zinc-800 border-l-2 bg-zinc-900/50 transition-colors ${
          open || active ? c.edge : c.edgeIdle
        }`}
      >
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex w-full items-center gap-2 px-3 py-2.5 text-left transition-colors hover:bg-zinc-900/80"
        >
          {active ? (
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              <span className={`absolute inline-flex h-full w-full animate-ping rounded-full ${c.dot} opacity-60`} />
              <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${c.dot}`} />
            </span>
          ) : (
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${c.dot} ${open ? "" : "opacity-50"}`} />
          )}
          <span className={`flex min-w-0 items-center gap-1.5 text-[10px] font-semibold ${c.text}`}>
            {icon}
            <span className="truncate leading-snug" title={title}>{title}</span>
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1.5">{aside}</span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-zinc-500 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
        {open && (
          <div className="border-t border-zinc-800/80 px-3 py-3">
            {note && <p className="mb-2.5 text-[11px] leading-relaxed text-zinc-500">↳ {note}</p>}
            {children}
          </div>
        )}
      </div>
    </section>
  );
}
