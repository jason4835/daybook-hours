/**
 * The AI budget: every Claude call reserves one unit here first, so the hosting plan's monthly allowance cannot be
 * spent by visitors or by scheduled work. Limits come from `ServerConfig` (DAYBOOK_AI_* variables).
 */
import { budgetedLlm, createLlm, type Llm, type LlmUsage } from "../../../engine";
import { updateJson } from "./counters";
import type { AiCaller, Deps } from "./deps";
import { API_KEYS } from "./keys";

/** Days in the rolling window, today included. */
export const AI_WINDOW_DAYS = 31;

export interface AiDayUsage {
  total: number;
  guest: number;
  system: number;
}

/** The blob at `API_KEYS.aiUsage`, by UTC date (yyyy-mm-dd). Holds the last `AI_WINDOW_DAYS` days only. */
export interface AiUsage {
  days: Record<string, AiDayUsage>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const utcDay = (date: Date) => date.toISOString().slice(0, 10);

/**
 * Reserves one Claude call for `who`, or refuses it. Allowed when the last 31 UTC days (today included) have used
 * fewer than `aiCallsPer31Days` calls in all, and today's guest or system calls are under their own daily limit.
 * Guests also have their own ceiling over the same 31 days (`aiGuestCallsPer31Days`), so anonymous visitors can never
 * use up the whole total: signed-in people and scheduled work always keep the rest. Signed-in people have no limit of
 * their own; only the rolling total bounds them.
 *
 * One blob, changed with a compare-and-set (lib/counters.ts): parallel requests cannot all read the same count and all
 * pass, so no cap is ever exceeded. A reservation that cannot be committed after a few tries is refused, like one over
 * a cap. A unit is reserved before the model call and never refunded.
 */
export async function reserveAiCall(deps: Pick<Deps, "store" | "now" | "config">, who: AiCaller): Promise<boolean> {
  const now = deps.now();
  const today = utcDay(now);
  const oldest = utcDay(new Date(now.getTime() - (AI_WINDOW_DAYS - 1) * DAY_MS));
  const { aiCallsPer31Days, aiGuestCallsPer31Days, aiGuestCallsPerDay, aiSystemCallsPerDay } = deps.config;

  const result = await updateJson<AiUsage>(deps.store, API_KEYS.aiUsage, (stored) => {
    // Only days inside the window count, and only they are written back (older days are pruned).
    const days: Record<string, AiDayUsage> = {};
    for (const [day, usage] of Object.entries(stored?.days ?? {})) if (day >= oldest) days[day] = usage;
    const sum = (field: keyof AiDayUsage) => Object.values(days).reduce((total, usage) => total + (usage[field] ?? 0), 0);
    const current: Partial<AiDayUsage> = days[today] ?? {};
    const day: AiDayUsage = { total: current.total ?? 0, guest: current.guest ?? 0, system: current.system ?? 0 };

    const allowed =
      sum("total") < aiCallsPer31Days &&
      (who !== "guest" || (day.guest < aiGuestCallsPerDay && sum("guest") < aiGuestCallsPer31Days)) &&
      (who !== "system" || day.system < aiSystemCallsPerDay);
    if (!allowed) return null;
    days[today] = {
      total: day.total + 1,
      guest: day.guest + (who === "guest" ? 1 : 0),
      system: day.system + (who === "system" ? 1 : 0),
    };
    return { days };
  });
  if (result.status === "written") return true;
  console.log(
    result.status === "busy"
      ? `AI budget: skipped a ${who} call, too many calls at once`
      : `AI budget: skipped a ${who} call, the allowance is used up`,
  );
  return false;
}

/** One `AI call:` log line per model response: model, token counts and who asked. Never prompt or response text. */
export function logAiUsage(who: AiCaller): (usage: LlmUsage) => void {
  return (usage) =>
    console.log(`AI call: model=${usage.model} input_tokens=${usage.inputTokens} output_tokens=${usage.outputTokens} for=${who}`);
}

/**
 * Claude for `who` behind the budget, or null when no credentials are configured in `env` (then nothing is ever
 * reserved, and callers use their no-model paths as before).
 */
export function budgetedClaude(
  deps: Pick<Deps, "store" | "now" | "config">,
  who: AiCaller,
  env: Record<string, string | undefined>,
): Llm | null {
  const inner = createLlm(env, logAiUsage(who));
  return inner ? budgetedLlm(inner, () => reserveAiCall(deps, who)) : null;
}
