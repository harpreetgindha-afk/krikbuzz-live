// One function that asks the AI. It has a time limit and a daily budget for each feature.
// It never throws: when anything goes wrong it answers null, and the feature carries on without AI.

export type Feature = "commentary" | "moderation" | "ask" | "summary";

export interface AiRequest {
  feature: Feature;
  system: string; // our instructions
  user: string; // the data for this one call
  maxTokens: number;
  timeoutMs: number;
}

/** Returns the AI's text, or null when there is none: no key, too slow, over budget, or an error. */
export type LLM = ((request: AiRequest) => Promise<string | null>) & {
  status(): "off" | "untested" | "ok" | "failing";
};

// Calls allowed per day. Each feature has its own, so busy commentary can never switch off moderation.
const DAILY_LIMIT: Record<Feature, number> = { commentary: 4000, moderation: 1000, ask: 800, summary: 100 };
const PAUSE_MS = 60_000;
const FAILURES_BEFORE_PAUSE = 5;

export function createLLM(env: Record<string, string | undefined> = process.env): LLM {
  // Any service that speaks the "OpenAI chat completions" format works. Which one is a setting, not code.
  const { LLM_API_KEY, LLM_MODEL, LLM_MODEL_SMART } = env;
  const baseUrl = (env.LLM_BASE_URL ?? "").replace(/\/+$/, ""); // a "/" typed at the end must not break the address
  const ready = Boolean(baseUrl && LLM_API_KEY && LLM_MODEL);
  const budgets = new Map<Feature, { day: string; used: number; failures: number; pausedUntil: number }>();
  let lastCallWorked: boolean | null = null;

  const ask = async ({ feature, system, user, maxTokens, timeoutMs }: AiRequest) => {
    if (!ready) return null;
    const today = new Date().toISOString().slice(0, 10);
    let budget = budgets.get(feature);
    if (!budget || budget.day !== today) {
      budget = { day: today, used: 0, failures: 0, pausedUntil: 0 };
      budgets.set(feature, budget);
    }
    if (budget.used >= DAILY_LIMIT[feature] || Date.now() < budget.pausedUntil) return null;
    budget.used++;

    try {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${LLM_API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: feature === "commentary" ? LLM_MODEL : LLM_MODEL_SMART || LLM_MODEL,
          temperature: 0,
          max_tokens: maxTokens,
          messages: [{ role: "system", content: system }, { role: "user", content: user }],
        }),
        signal: AbortSignal.timeout(timeoutMs), // a slow AI is treated like a broken one
      });
      if (!res.ok) throw new Error(`the AI service answered ${res.status}`);
      const text = (await res.json()).choices?.[0]?.message?.content;
      if (typeof text !== "string" || text.trim() === "") throw new Error("the AI sent no text");
      budget.failures = 0;
      lastCallWorked = true;
      return text.trim();
    } catch (err) {
      const reason = (err as Error).message;
      lastCallWorked = false;
      budget.failures++;
      // "429" means too many requests. That, or five failures in a row, rests this feature for a minute.
      if (reason.includes("429") || budget.failures >= FAILURES_BEFORE_PAUSE) {
        budget.failures = 0;
        budget.pausedUntil = Date.now() + PAUSE_MS;
        console.error(`AI ${feature} paused for a minute: ${reason}`);
      }
      return null;
    }
  };

  const status = () => (!ready ? "off" : lastCallWorked === null ? "untested" : lastCallWorked ? "ok" : "failing");
  return Object.assign(ask, { status });
}
