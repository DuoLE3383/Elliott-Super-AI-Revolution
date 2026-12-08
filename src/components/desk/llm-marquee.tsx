"use client";
 export function LlmMarquee(props: any) {
  const logs = props.logs;
  const parts = Array.isArray(logs) ? logs.map((l) => typeof l === "string" ? l : (l?.text ?? l?.message ?? l?.title ?? JSON.stringify(l))) : [];
  const text = parts.length ? parts.join("  -  ") : "LLM scanning 62 combos  -  gate 5m pass  -  session BEAR -51  -  wyckoff DIST Phase B  -  waiting for next 5m tick  -  ";
  return (
    <div className="relative overflow-hidden border-t border-white/10 bg-black/70 py-1">
      <div className="marquee-track whitespace-nowrap text-xs text-zinc-300"><span>{text}</span><span>{text}</span></div>
      <style>{".marquee-track{display:inline-block;animation:marqueeMove 120s linear infinite}@keyframes marqueeMove{from{transform:translateX(0)}to{transform:translateX(-50%)}}"}</style>
    </div>
  );
}
