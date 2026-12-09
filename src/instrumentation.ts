export async function register() {
  // Only run the engine if we are in the Node.js runtime (not Edge)
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const engine = await import("./lib/engine");
      
      // Safely check which function exists in your engine.ts before calling
      if (typeof (engine as any).startEngine === "function") {
        (engine as any).startEngine();
      } else if (typeof (engine as any).initEngine === "function") {
        (engine as any).initEngine();
      } else if (typeof (engine as any).runEngine === "function") {
        (engine as any).runEngine();
      }
    } catch (err) {
      console.error("⚠️ Instrumentation hook failed:", err);
      // We do NOT throw the error here, so the Next.js server stays alive
    }
  }
}
