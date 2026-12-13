/**
 * Settings: one page, one column, a section per concern, each on the page under a rule (Block), no boxes. It replaced
 * the Data screen and holds everything that was there: sign-in (Account), the sender profile, the data mode and Nappr's
 * inventory (Data). It adds this browser's preferences (src/lib/prefs.ts), Lucy's standing instructions and a read-only
 * list of what the deployment is connected to. Each section has an id, so /settings#sender scrolls to it; /data
 * redirects to /settings#data (router.tsx).
 *
 * Privacy is decided by the server, as before: guests get no private inventory or preview rows, and uploads, the sender
 * profile, crawls and routines need a signed-in session whatever this page shows.
 */
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronDown, FileText, Upload } from "lucide-react";
import type { SenderProfile } from "@shared/types";
import type { SessionInfo, Summary } from "@shared/api";
import { DEFAULT_SENDER } from "@shared/constants";
import { ROUTINES_PAUSED_TEXT } from "@shared/lucy";
import {
  errorMessage,
  lucyQuery,
  useInventory,
  useSaveSettings,
  useSession,
  useSettings,
  useSignIn,
  useSignOut,
  useSummary,
  useUploadInventory,
} from "@/api/hooks";
import { ApiError } from "@/api/client";
import { listingsReadText } from "@/components/AppShell";
import { pausedDataText } from "@/lib/platform";
import { RoutineRow } from "@/components/lucy/Routines";
import { Badge, Block, BlockHeader, Button, ErrorState, GroupedOptions, PageHeader, Skeleton, StatLine } from "@/components/ui";
import { zoneChoices } from "@/lib/filters";
import { cn, count, money } from "@/lib/format";
import { modKey } from "@/lib/keys";
import { setPref, usePrefs } from "@/lib/prefs";
import { formatLocalDate, formatWhenNY } from "@/lib/time";

/** Sections clear the phone's sticky header (101 px) when scrolled to by their hash. */
const SECTION = "scroll-mt-4 max-lg:scroll-mt-28";

/** What the passcode unlocks, in one sentence (the server enforces each of these). */
const UNLOCKS =
  "Nappr’s private inventory and the supplier trace, day-sheet share links, running a crawl, saving the sender profile, Lucy’s standing instructions, and sending approved emails where this deployment is set up for it";

export default function Settings() {
  const session = useSession();
  const settings = useSettings();
  const signedIn = !!session.data?.signedIn;
  // Scroll again once the sections above have their real height.
  useHashScroll(!session.isLoading && !settings.isLoading);
  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 md:px-8 md:py-8">
      <div className="max-w-[880px]">
        <PageHeader title="Settings" sub="Sign-in, the sender profile, this browser’s preferences, connections and data." />
        <div className="space-y-7">
          <AccountSection />
          <SenderSection signedIn={signedIn} />
          <PreferencesSection />
          <LucySection signedIn={signedIn} loading={session.isLoading} />
          <ConnectionsSection session={session.data} />
          <DataSection signedIn={signedIn} />
        </div>
      </div>
    </div>
  );
}

/** Brings the section named by the address's hash into view, on arrival, on each new hash, and when `ready` turns true. */
function useHashScroll(ready: boolean) {
  const { hash, key } = useLocation();
  useEffect(() => {
    if (!hash) return;
    const el = document.getElementById(decodeURIComponent(hash.slice(1)));
    el?.scrollIntoView({ block: "start" });
  }, [hash, key, ready]);
}

// ---------------------------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------------------------

export function AccountSection() {
  const { data, isLoading, isError, error, refetch } = useSession();
  const signIn = useSignIn();
  const signOut = useSignOut();
  const [code, setCode] = useState("");
  const [email, setEmail] = useState("");
  const id = useId();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!code || !email.trim()) return;
    signIn.mutate({ email: email.trim(), password: code }, {
      onSuccess: () => {
        setCode("");
        toast.success("Signed in", { description: "Private data and crawls are unlocked for this browser." });
      },
    });
  };

  const wrong = signIn.error instanceof ApiError && (signIn.error.status === 401 || signIn.error.status === 403);

  return (
    <Block id="account" aria-labelledby="account-h" className={SECTION}>
      <BlockHeader id="account-h" title="Account" meta={data ? data.signedIn ? <Badge tone="good" boxed>Signed in</Badge> : <Badge boxed>Guest</Badge> : null} />
      {isLoading ? (
        <Skeleton className="h-20" />
      ) : isError ? (
        <ErrorState compact error={error} onRetry={() => refetch()} />
      ) : data?.signedIn ? (
        <div>
          <p className="text-[14px] text-ink-2">You’re signed in to the Nappr workspace. Approvals are shared with everyone signed in.</p>
          <p className="mt-1 text-[13px] text-muted">Unlocked now: {UNLOCKS}.</p>
          <Button
            className="mt-4"
            onClick={() =>
              signOut.mutate(undefined, {
                onSuccess: () => {
                  // The sign-in observer still holds the passcode it sent. Signing out also clears every private
                  // answer from the cache (`dropSessionData` in api/hooks.ts).
                  signIn.reset();
                  toast("Signed out");
                },
                onError: (e) => toast.error("Couldn’t sign out", { description: errorMessage(e) }),
              })
            }
            loading={signOut.isPending}
          >
            Sign out
          </Button>
        </div>
      ) : data && !data.privateAvailable ? (
        <div>
          <p className="text-[14px] font-medium text-ink">Sign-in is not configured</p>
          <p className="mt-1 max-w-[72ch] text-[13px] text-muted">Contact your workspace administrator to enable access.</p>
        </div>
      ) : (
        <form onSubmit={submit}>
          <p className="max-w-[72ch] text-[14px] text-ink-2">Signing in with email and password unlocks {UNLOCKS}.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-[12px] font-medium text-muted">Email</span>
              <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className="h-9 w-full rounded-lg border border-field bg-surface px-3 text-[14px]" />
            </label>
            <label htmlFor={id} className="block">
              <span className="mb-1 block text-[12px] font-medium text-muted">Password</span>
              <input
                id={id}
                type="password"
                autoComplete="current-password"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                aria-invalid={wrong || undefined}
                aria-describedby={signIn.isError ? `${id}-err` : undefined}
                className={cn("h-9 w-full rounded-lg border bg-surface px-3 text-[14px]", wrong ? "border-bad" : "border-field")}
              />
            </label>
            <div className="flex items-end">
              <Button type="submit" variant="primary" loading={signIn.isPending} disabled={!code || !email.trim()}>
                Sign in
              </Button>
            </div>
          </div>
          {signIn.isError ? (
            <p id={`${id}-err`} role="alert" className="mt-1.5 text-[12px] text-bad">
              {wrong ? "Email or password is incorrect." : errorMessage(signIn.error)}
            </p>
          ) : null}
        </form>
      )}
    </Block>
  );
}

// ---------------------------------------------------------------------------------------------
// Sender profile
// ---------------------------------------------------------------------------------------------

const FIELDS: { key: keyof SenderProfile; label: string; type?: string; autoComplete?: string; required?: boolean }[] = [
  { key: "name", label: "Name", autoComplete: "name", required: true },
  { key: "title", label: "Title", autoComplete: "organization-title", required: true },
  { key: "company", label: "Company", autoComplete: "organization", required: true },
  { key: "email", label: "Email", type: "email", autoComplete: "email" },
  { key: "phone", label: "Phone", type: "tel", autoComplete: "tel" },
  { key: "signatureNote", label: "Signature line" },
];

export function SenderSection({ signedIn }: { signedIn: boolean }) {
  const settings = useSettings();
  const save = useSaveSettings();
  const [form, setForm] = useState<SenderProfile>({ ...DEFAULT_SENDER });
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (settings.data && !dirty) setForm(settings.data.sender);
  }, [settings.data, dirty]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(
      { sender: form },
      {
        onSuccess: () => {
          setDirty(false);
          toast.success("Sender profile saved", { description: "New drafts are signed with it." });
        },
        onError: (e) => toast.error("Not saved", { description: errorMessage(e) }),
      },
    );
  };

  return (
    <Block id="sender" aria-labelledby="sender-h" className={SECTION}>
      <BlockHeader id="sender-h" title="Sender profile" meta="signs every outreach draft" />
      {settings.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-3">
          {FIELDS.map((f) => (
            <Skeleton key={f.key} className="h-14" />
          ))}
        </div>
      ) : settings.isError ? (
        <ErrorState compact error={settings.error} onRetry={() => settings.refetch()} />
      ) : (
        <form onSubmit={submit}>
          <fieldset disabled={!signedIn} className="grid min-w-0 gap-3 sm:grid-cols-3">
            <legend className="sr-only">Sender details</legend>
            {FIELDS.map((f) => (
              <label key={f.key} className="block">
                <span className="mb-1 block text-[12px] font-medium text-muted">
                  {f.label}
                  {f.required ? "" : " (optional)"}
                </span>
                <input
                  type={f.type ?? "text"}
                  autoComplete={f.autoComplete}
                  required={f.required}
                  value={(form[f.key] as string | undefined) ?? ""}
                  onChange={(e) => {
                    setDirty(true);
                    setForm((s) => ({ ...s, [f.key]: e.target.value || (f.required ? "" : undefined) }));
                  }}
                  className="h-9 w-full rounded-lg border border-field bg-surface px-3 text-[14px] disabled:bg-paper disabled:text-ink-2"
                />
              </label>
            ))}
          </fieldset>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {signedIn ? (
              <Button type="submit" variant="primary" loading={save.isPending} disabled={!dirty || !form.name || !form.title || !form.company}>
                Save profile
              </Button>
            ) : (
              <p className="text-[13px] text-muted">
                <Link to="#account" className="link">
                  Sign in
                </Link>{" "}
                to change who drafts are signed by.
              </p>
            )}
          </div>
        </form>
      )}
    </Block>
  );
}

// ---------------------------------------------------------------------------------------------
// Preferences (this browser only)
// ---------------------------------------------------------------------------------------------

/** One preference: its label and description on the left edge, the control at the right edge. */
function PrefRow({ id, label, description, control, stack }: { id: string; label: string; description: ReactNode; control: ReactNode; stack?: boolean }) {
  return (
    <li className={cn("flex gap-x-6 gap-y-2 py-3", stack ? "flex-col sm:flex-row sm:items-center sm:justify-between" : "items-start justify-between")}>
      <div className="min-w-0">
        <label htmlFor={id} className="block text-[14px] font-medium text-ink">
          {label}
        </label>
        <p id={`${id}-d`} className="mt-0.5 text-[13px] text-muted">
          {description}
        </p>
      </div>
      <div className="shrink-0">{control}</div>
    </li>
  );
}

function PrefCheckbox({ id, checked, onChange }: { id: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <input
      id={id}
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      aria-describedby={`${id}-d`}
      className="mt-1 size-4 cursor-pointer accent-sky"
    />
  );
}

export function PreferencesSection() {
  const prefs = usePrefs();
  const id = useId();
  return (
    <Block id="preferences" aria-labelledby="preferences-h" className={SECTION}>
      <BlockHeader id="preferences-h" title="Preferences" meta="saved in this browser only" />
      <ul className="-mt-3 divide-y divide-line">
        <PrefRow
          id={`${id}-tips`}
          label="Hover explanations"
          description="Short explanations when the pointer rests on parts of a lead, such as its score, Nappr status and hour strip. Off unless you turn them on."
          control={<PrefCheckbox id={`${id}-tips`} checked={prefs.hoverTips} onChange={(v) => setPref("hoverTips", v)} />}
        />
        <PrefRow
          id={`${id}-keys`}
          label="Keyboard shortcuts"
          description={`Single keys such as g then l for Leads, j and k to move between leads, and / to search. ${modKey}K and Esc always work.`}
          control={<PrefCheckbox id={`${id}-keys`} checked={prefs.shortcuts} onChange={(v) => setPref("shortcuts", v)} />}
        />
        <PrefRow
          id={`${id}-zone`}
          stack
          label="Default zone"
          description="Leads opens on this zone when you go there from the menu. Links that already filter are left alone, and any zone can still be picked there."
          control={
            <span className="relative block">
              <select
                id={`${id}-zone`}
                value={prefs.defaultZone ?? ""}
                onChange={(e) => setPref("defaultZone", e.target.value || null)}
                aria-describedby={`${id}-zone-d`}
                className="h-9 w-full appearance-none rounded-lg border border-field bg-surface pr-8 pl-3 text-[14px] text-ink sm:w-[240px]"
              >
                <option value="">All zones</option>
                <GroupedOptions options={zoneChoices()} />
              </select>
              <ChevronDown className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
            </span>
          }
        />
      </ul>
    </Block>
  );
}

// ---------------------------------------------------------------------------------------------
// Lucy
// ---------------------------------------------------------------------------------------------

/** The line under Lucy's heading; while the daily crawl is paused it says her standing instructions are paused too. */
export function lucyIntroText(dailyPaused: boolean): string {
  const base = "Standing instructions are what Lucy runs after each morning’s crawl. She prepares drafts only; you approve each one.";
  return dailyPaused ? `${base} ${ROUTINES_PAUSED_TEXT}` : base;
}

export function LucySection({ signedIn, loading }: { signedIn: boolean; loading?: boolean }) {
  // Public and already cached: only whether the daily crawl is paused, which pauses the standing instructions too.
  const summary = useSummary();
  // The same query as Lucy's screen (one cache entry); guests have no standing instructions, so nothing is asked.
  const lucy = useQuery({ ...lucyQuery(), enabled: signedIn, refetchOnWindowFocus: false });
  const routines = lucy.data?.routines;
  return (
    <Block id="lucy" aria-labelledby="lucy-h" className={SECTION}>
      <BlockHeader
        id="lucy-h"
        title="Lucy"
        meta={signedIn && routines?.length ? `${count(routines.length)} standing ${routines.length === 1 ? "instruction" : "instructions"}` : undefined}
        actions={
          <Link to="/lucy" className="link text-[13px] whitespace-nowrap">
            Open Lucy
          </Link>
        }
      />
      <p className="text-[13px] text-muted">{lucyIntroText(!!summary.data?.dailyPaused)}</p>
      {loading ? (
        <Skeleton className="mt-3 h-10" />
      ) : !signedIn ? (
        <p className="mt-3 text-[14px] text-ink-2">
          Standing instructions need sign-in.{" "}
          <Link to="#account" className="link">
            Sign in above
          </Link>{" "}
          to see and remove the Nappr workspace’s.
        </p>
      ) : lucy.isLoading ? (
        <Skeleton className="mt-3 h-10" />
      ) : lucy.isError ? (
        <ErrorState compact error={lucy.error} onRetry={() => lucy.refetch()} />
      ) : routines?.length ? (
        <ul className="mt-2 divide-y divide-line">
          {routines.map((r) => (
            <RoutineRow key={r.id} routine={r} />
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-[14px] text-ink-2">No standing instructions. Ask Lucy for one, such as “prepare 25 outreach emails every morning”.</p>
      )}
    </Block>
  );
}

// ---------------------------------------------------------------------------------------------
// Connections (read only)
// ---------------------------------------------------------------------------------------------

export interface ConnectionLine {
  label: string;
  status: string;
  tone: "good" | "neutral";
  meaning: string;
}

/**
 * What the deployment is connected to, from the session and the data's freshness, plus a line while the daily crawl is
 * paused. Never a key, an address or a value.
 */
export function connectionLines(session: SessionInfo, freshness: Summary["freshness"] | undefined, dailyPaused = false): ConnectionLine[] {
  const lines: ConnectionLine[] = [
    session.llm
      ? { label: "Claude", status: "Connected", tone: "good", meaning: "Outreach drafts and Lucy’s plans are written by Claude while its allowance lasts; templates and rules otherwise." }
      : { label: "Claude", status: "Not set", tone: "neutral", meaning: "Outreach drafts come from a template and Lucy plans with her own rules." },
    session.stringKey
      ? { label: "String", status: "Connected", tone: "good", meaning: "Live reads of the sites that only open in a browser, as well as Fetch and Search." }
      : { label: "String", status: "Not set", tone: "neutral", meaning: "Sites that only open in a browser are read from saved pages; Fetch and Search still run." },
    session.emailSends
      ? { label: "Email sending", status: "Live", tone: "good", meaning: "Approving a draft can send a real email from Daybook; you confirm each one first." }
      : { label: "Email sending", status: "Preview", tone: "neutral", meaning: "Approving a draft builds the email as a preview; nothing is sent from this session." },
  ];
  if (freshness) {
    const read = listingsReadText(freshness.source, freshness.snapshotDate, freshness.capturedAt);
    lines.push(
      freshness.source === "live"
        ? { label: "Data last read", status: "Own crawl", tone: "good", meaning: `${read}, by this deployment’s own crawl.` }
        : { label: "Data last read", status: "Bundled", tone: "neutral", meaning: `${read}, from the dataset bundled with this deployment.` },
    );
  }
  if (dailyPaused) {
    lines.push({ label: "Daily crawl", status: "Paused", tone: "neutral", meaning: `No crawl runs on a schedule, so the ${pausedDataText(freshness)}. ${ROUTINES_PAUSED_TEXT}` });
  }
  return lines;
}

export function ConnectionsSection({ session }: { session: SessionInfo | undefined }) {
  const summary = useSummary();
  const lines = session ? connectionLines(session, summary.data?.freshness, summary.data?.dailyPaused) : null;
  return (
    <Block id="connections" aria-labelledby="connections-h" className={SECTION}>
      <BlockHeader id="connections-h" title="Connections" meta="set on the server; read only here" />
      {lines ? (
        <ul className="-mt-2 divide-y divide-line">
          {lines.map((l) => (
            <li
              key={l.label}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 py-2.5 sm:grid-cols-[136px_96px_minmax(0,1fr)] sm:items-baseline"
            >
              <span className="text-[14px] font-medium text-ink">{l.label}</span>
              <span className="justify-self-end sm:justify-self-start">
                <Badge tone={l.tone}>{l.status}</Badge>
              </span>
              <span className="col-span-2 text-[13px] text-ink-2 sm:col-span-1">{l.meaning}</span>
            </li>
          ))}
        </ul>
      ) : (
        <Skeleton className="h-32" />
      )}
    </Block>
  );
}

// ---------------------------------------------------------------------------------------------
// Data: the data mode and Nappr's inventory (from the Data screen)
// ---------------------------------------------------------------------------------------------

function FilePick({ label, hint, file, onFile }: { label: string; hint: string; file: File | null; onFile: (f: File | null) => void }) {
  const id = useId();
  return (
    <div>
      <label
        htmlFor={id}
        className={cn(
          "flex cursor-pointer items-center gap-3 rounded-lg border border-dashed px-3 py-3 transition-colors focus-within:outline-2 focus-within:outline-sky",
          file ? "border-ink-2 bg-surface" : "border-line-strong hover:bg-hover",
        )}
      >
        <FileText className="size-5 shrink-0 text-muted" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-medium">{label}</span>
          <span className="block truncate text-[12px] text-muted">{file ? `${file.name}, ${Math.round(file.size / 1024)} KB` : hint}</span>
        </span>
        <span className="text-[12px] font-medium text-ink-2 underline decoration-line-strong underline-offset-[3px]">{file ? "Change" : "Choose file"}</span>
        <input id={id} type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
      </label>
    </div>
  );
}

export function DataSection({ signedIn }: { signedIn: boolean }) {
  const session = useSession();
  const inv = useInventory();
  const upload = useUploadInventory();
  const [hotels, setHotels] = useState<File | null>(null);
  const [rates, setRates] = useState<File | null>(null);

  const submit = () => {
    if (!hotels || !rates) return;
    upload.mutate(
      { hotels, rates },
      {
        onSuccess: (s) => {
          toast.success("Inventory loaded", { description: `${count(s.hotels)} hotels and ${count(s.offers)} day-stay offers. Radar now compares against them.` });
          setHotels(null);
          setRates(null);
        },
        onError: (e) => toast.error("Upload failed", { description: errorMessage(e) }),
      },
    );
  };

  const s = session.data;
  const d = inv.data;
  return (
    <Block id="data" aria-labelledby="data-h" className={SECTION}>
      <BlockHeader
        id="data-h"
        title="Data"
        meta={s ? s.mode === "private" ? <Badge tone="ink" boxed>Private</Badge> : <Badge boxed>Demo data</Badge> : null}
      />
      {session.isLoading ? (
        <Skeleton className="h-20" />
      ) : session.isError ? (
        <ErrorState compact error={session.error} onRetry={() => session.refetch()} />
      ) : s ? (
        <>
          <p className="max-w-[72ch] text-[14px] text-ink-2">
            {s.mode === "private"
              ? "Nappr’s side of every comparison comes from Jared’s uploaded inventory, with real rates by date and window. Only signed-in sessions see it."
              : "Everything shown comes from public pages. Nappr’s side is its own public New York listing."}
          </p>
          <dl className="mt-3 divide-y divide-line border-y border-line">
            <StatLine label="Private mode" value={s.privateAvailable ? "Available with the passcode" : "Not configured"} />
            {/* A guest's workspace is an internal id nobody acts on; signed in, it names the shared workspace. */}
            {s.signedIn ? <StatLine label="Workspace" value={<span className="font-mono text-[12px] break-all">{s.workspace}</span>} /> : null}
          </dl>
        </>
      ) : null}

      <h3 className="mt-6 flex flex-wrap items-baseline gap-x-3 text-[14px] font-semibold text-ink">
        Nappr inventory
        {d ? <span className="text-[13px] font-normal text-muted">{d.mode === "private" ? "private upload" : "public listing"}</span> : null}
      </h3>
      <div className="mt-2 grid gap-6 md:grid-cols-2 [&>*]:min-w-0">
        <div>
          {inv.isLoading ? (
            <Skeleton className="h-28" />
          ) : inv.isError ? (
            <ErrorState compact error={inv.error} onRetry={() => inv.refetch()} />
          ) : d ? (
            <dl className="divide-y divide-line">
              <StatLine label="Source" value={d.sourceLabel} />
              <StatLine label="Hotels" value={count(d.hotels)} />
              <StatLine label="Day-stay offers" value={d.offers ? count(d.offers) : "None (one “from” price per hotel)"} />
              {d.dateRange ? <StatLine label="Dates covered" value={`${formatLocalDate(d.dateRange.from)} to ${formatLocalDate(d.dateRange.to)}`} /> : null}
              {d.capturedAt ? <StatLine label="Loaded" value={formatWhenNY(d.capturedAt)} /> : null}
            </dl>
          ) : null}
        </div>
        <div>
          {signedIn ? (
            <div className="space-y-2">
              <p className="text-[13px] text-ink-2">Upload both CSV exports. They stay on the server behind the passcode and are never shown to visitors.</p>
              <FilePick label="Hotels file" hint="nyc_hotels.csv" file={hotels} onFile={setHotels} />
              <FilePick label="Rates file" hint="nyc_hotel_rates.csv" file={rates} onFile={setRates} />
              <Button variant="primary" onClick={submit} disabled={!hotels || !rates} loading={upload.isPending} className="mt-1">
                <Upload className="size-4" aria-hidden /> Upload and preview
              </Button>
            </div>
          ) : s && !s.privateAvailable ? (
            <p className="text-[13px] text-ink-2">Private inventory is switched off on this deployment, so there is nothing to upload here.</p>
          ) : (
            <p className="text-[13px] text-ink-2">
              Private inventory (real rates by date and window) loads in one step once you’re signed in.{" "}
              <Link to="#account" className="link">
                Sign in above
              </Link>{" "}
              to upload it.
            </p>
          )}
        </div>
      </div>
      {d?.preview?.length ? (
        <div className="mt-5 border-t border-line">
          <div className="pt-3 text-[12px] font-medium text-muted">Parsed preview of the first {d.preview.length} hotels</div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-[13px]">
              <thead>
                <tr className="border-b border-line text-left text-[12px] text-muted">
                  <th scope="col" className="py-2 pr-2 font-medium">Hotel</th>
                  <th scope="col" className="px-2 py-2 font-medium">City</th>
                  <th scope="col" className="px-2 py-2 font-medium">Source</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">Offers</th>
                  <th scope="col" className="py-2 pl-2 text-right font-medium">Lowest</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.preview.map((p, i) => (
                  <tr key={i}>
                    <td className="py-2 pr-2 font-medium">{p.name}</td>
                    <td className="px-2 py-2 text-ink-2">{p.city ?? "—"}</td>
                    <td className="px-2 py-2 text-ink-2">{p.source}</td>
                    <td className="px-2 py-2 text-right tnum">{count(p.offers)}</td>
                    <td className="py-2 pl-2 text-right tnum">{money(p.minPrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </Block>
  );
}
