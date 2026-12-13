import { TIMEZONE } from "../../../shared/constants";

const DAY_MS = 24 * 3600 * 1000;

/** Local (New York) date of `instant`, YYYY-MM-DD. */
export function localDate(instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE, dateStyle: "short" }).format(instant);
}

/** Monday of the local week containing `instant`, and the local date seven days before it. */
export function weekWindow(instant: Date): { weekOf: string; since: string } {
  const today = new Date(`${localDate(instant)}T00:00:00Z`);
  const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY_MS);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { weekOf: iso(monday), since: iso(new Date(monday.getTime() - 7 * DAY_MS)) };
}

/**
 * Next time a "M H * * D" cron fires after `now` (UTC). Only the shapes in SCHEDULE are needed: fixed minute and hour,
 * every day or one weekday.
 */
export function nextCronRun(cron: string, now: Date): string {
  const [minute, hour, , , weekday] = cron.split(" ");
  const next = new Date(now);
  next.setUTCHours(Number(hour), Number(minute), 0, 0);
  while (next <= now || (weekday !== "*" && next.getUTCDay() !== Number(weekday))) {
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return next.toISOString();
}
