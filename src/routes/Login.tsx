import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import type { SessionInfo } from "@shared/api";
import { useQueryClient } from "@tanstack/react-query";
import { dropSessionData, errorMessage, keys, useSession, useSignIn } from "@/api/hooks";
import { Button, Skeleton, StatusMessage } from "@/components/ui";
import { ShellSkeleton, StandaloneFrame } from "@/components/AppShell";

export function returnPath(value: string | null): string {
  return value && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\") && !value.startsWith("/login") ? value : "/";
}

/**
 * Whether a visitor enters the workspace or is sent to /login. Only a deployment that says it requires sign-in
 * (DAYBOOK_REQUIRE_LOGIN=1) sends anyone to /login; an answer without the flag is treated as requiring it.
 */
export function accessFor(session: Pick<SessionInfo, "signedIn"> & Partial<Pick<SessionInfo, "loginRequired">>): "enter" | "login" {
  return session.signedIn || session.loginRequired === false ? "enter" : "login";
}

function LoginFrame({ children }: { children: ReactNode }) {
  return <StandaloneFrame footer="Nappr team workspace, access by invitation">{children}</StandaloneFrame>;
}

/** The form's shape while sign-in availability is checked: two fields and the button, where they will appear. */
function FormSkeleton() {
  return <div className="mt-9" role="status" aria-label="Checking sign-in availability">
    <Skeleton className="h-3.5 w-12" />
    <Skeleton className="mt-2 mb-5 h-12 w-full rounded-lg" />
    <Skeleton className="h-3.5 w-16" />
    <Skeleton className="mt-2 h-12 w-full rounded-lg" />
    <Skeleton className="mt-5 h-12 w-full rounded-lg" />
  </div>;
}

/** Mount no workspace components or data queries until the server confirms the session. */
export function RequireLogin({ children }: { children: ReactNode }) {
  const session = useSession();
  const location = useLocation();
  const qc = useQueryClient();
  useEffect(() => {
    const expired = () => {
      qc.setQueryData(keys.session, (s: Record<string, unknown> | undefined) => ({ ...s, signedIn: false }));
      dropSessionData(qc);
    };
    window.addEventListener("daybook:login-required", expired);
    return () => window.removeEventListener("daybook:login-required", expired);
  }, [qc]);
  if (session.isPending) return <ShellSkeleton />;
  if (session.isError) return <LoginFrame><StatusMessage alert label="Sign-in" title="Daybook couldn’t check your access" actions={<Button variant="primary" onClick={() => session.refetch()}>Try again</Button>}>{errorMessage(session.error)}</StatusMessage></LoginFrame>;
  if (accessFor(session.data) === "login") return <Navigate replace to={`/login?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`} />;
  return children;
}

export default function Login() {
  const session = useSession();
  const signIn = useSignIn();
  const location = useLocation();
  const [passcode, setPasscode] = useState("");
  const [email, setEmail] = useState("");
  const [visible, setVisible] = useState(false);
  useEffect(() => { document.title = "Sign in to Daybook"; }, []);
  if (session.data?.signedIn) return <Navigate replace to={returnPath(new URLSearchParams(location.search).get("next"))} />;
  const unavailable = session.data?.privateAvailable === false;
  const guestsWelcome = session.data?.loginRequired === false;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!passcode || unavailable || signIn.isPending) return;
    signIn.mutate({ email: email.trim(), password: passcode }, { onSuccess: () => { setPasscode(""); signIn.reset(); } });
  }
  return <LoginFrame>
    <p className="text-[13px] font-medium text-sky-ink">Your partner desk</p>
    <h1 className="mt-2 font-display text-[34px] leading-tight text-ink">Sign in to Daybook</h1>
    {session.isPending ? <FormSkeleton /> : session.isError ? <div className="mt-8" role="alert"><p className="text-[15px] text-ink-2">{errorMessage(session.error)}</p><Button className="mt-4" variant="primary" onClick={() => session.refetch()}>Try again</Button></div> : unavailable ? <p role="alert" className="mt-8 rounded-lg border border-line-strong bg-surface p-4 text-sm leading-relaxed">Sign-in hasn’t been set up yet. Ask your workspace administrator to enable access.{guestsWelcome ? "" : " Workspace data remains locked."}</p> : <form onSubmit={submit} className="mt-9">
      <label htmlFor="login-email" className="text-sm font-semibold">Email</label>
      <input id="login-email" name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={254} value={email} onChange={(e) => { setEmail(e.target.value); if (signIn.isError) signIn.reset(); }} className="mb-5 mt-2 block h-12 w-full rounded-lg border border-field bg-surface px-3 text-base" />
      <label htmlFor="workspace-passcode" className="text-sm font-semibold">Password</label>
      <div className="mt-2 flex rounded-lg border border-field bg-surface has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-sky">
        <input id="workspace-passcode" name="password" type={visible ? "text" : "password"} autoComplete="current-password" required maxLength={200} value={passcode} onChange={(e) => { setPasscode(e.target.value); if (signIn.isError) signIn.reset(); }} aria-describedby={signIn.isError ? "login-error" : "login-help"} aria-invalid={signIn.isError || undefined} className="min-w-0 flex-1 rounded-lg bg-transparent px-3 py-3 text-base outline-none" />
        <button type="button" onClick={() => setVisible(!visible)} aria-label={visible ? "Hide password" : "Show password"} aria-pressed={visible} className="rounded-md px-4 text-sm font-medium text-muted hover:text-ink">{visible ? "Hide" : "Show"}</button>
      </div>
      {signIn.isError && <p id="login-error" role="alert" className="mt-3 text-sm text-bad">{errorMessage(signIn.error)}</p>}
      <Button type="submit" variant="primary" className="mt-5 h-12 w-full" loading={signIn.isPending} disabled={!passcode || !email.trim()}>{signIn.isPending ? "Signing in…" : "Sign in"}</Button>
      <p id="login-help" className="mt-5 text-sm leading-relaxed text-muted">Need access or help signing in? Contact your Nappr workspace administrator.</p>
    </form>}
    {guestsWelcome && <Link to="/" className="link mt-6 text-[14px]">Continue as a guest with public listings</Link>}
  </LoginFrame>;
}
