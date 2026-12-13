export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const int = new Intl.NumberFormat("en-US");

export function money(n: number | undefined | null, opts: { cents?: boolean; currency?: string } = {}): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (opts.currency && opts.currency !== "USD") {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: opts.currency, maximumFractionDigits: opts.cents ? 2 : 0 }).format(n);
  }
  return opts.cents ? usd2.format(n) : usd0.format(Math.round(n));
}

export function count(n: number | undefined | null): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return int.format(n);
}

export function pct(n: number | undefined | null, opts: { sign?: boolean } = {}): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const r = Math.round(n * 10) / 10;
  const s = `${Math.abs(r) % 1 === 0 ? Math.abs(r).toFixed(0) : Math.abs(r).toFixed(1)}%`;
  if (!opts.sign) return r < 0 ? `−${s}` : s;
  if (r > 0) return `+${s}`;
  if (r < 0) return `−${s}`;
  return s;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${count(n)} ${n === 1 ? one : many}`;
}

export function rating(n: number | undefined): string {
  if (n == null || !Number.isFinite(n)) return "";
  return n.toFixed(1);
}

export function wordCount(s: string): number {
  const t = s.trim();
  return t ? t.split(/\s+/).length : 0;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Gmail compose link. Opens a prefilled draft in the user's own Gmail; the app sends nothing. */
export function gmailComposeUrl(to: string | undefined, subject: string, body: string): string {
  const p = new URLSearchParams({ view: "cm", fs: "1", su: subject, body });
  if (to) p.set("to", to);
  return `https://mail.google.com/mail/?${p.toString()}`;
}

export function mailtoUrl(to: string | undefined, subject: string, body: string): string {
  const q = `subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  return `mailto:${to ? encodeURIComponent(to) : ""}?${q}`;
}
