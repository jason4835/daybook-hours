import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import Login, { accessFor, RequireLogin, returnPath } from "./Login";

function render(signedIn: boolean, available = true, gate = false, loginRequired?: boolean) {
  const client = new QueryClient();
  client.setQueryData(["session"], { signedIn, privateAvailable: available, ...(loginRequired === undefined ? {} : { loginRequired }) });
  return renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter>{gate ? <RequireLogin><p>Private dashboard</p></RequireLogin> : <Login />}</MemoryRouter></QueryClientProvider>);
}
describe("login screen", () => {
  it("shows a labelled password field and no guest bypass", () => {
    const html = render(false);
    expect(html).toContain('type="password"');
    expect(html).toContain('type="email"');
    expect(html.toLowerCase()).toContain('autocomplete="username"');
    expect(html.toLowerCase()).toContain('autocomplete="current-password"');
    expect(html).toContain("Sign in to Daybook");
    expect(html).not.toContain("Private dashboard");
  });
  it("keeps the dashboard unmounted until signed in", () => {
    expect(render(false, true, true)).not.toContain("Private dashboard");
    expect(render(true, true, true)).toContain("Private dashboard");
  });
  it("shows the shell's outline, not the page or the login screen, while the session is checked", () => {
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    const html = renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter><RequireLogin><p>Private dashboard</p></RequireLogin></MemoryRouter></QueryClientProvider>);
    expect(html).toContain('aria-label="Checking your session"');
    expect(html).toContain("skeleton");
    expect(html).not.toContain("Private dashboard");
    expect(html).not.toContain("Access by invitation");
  });
  it("explains unavailable access without exposing a form", () => {
    const html = render(false, false);
    expect(html).toContain("Workspace data remains locked");
    expect(html).not.toContain("<form");
  });
  it("only returns to local workspace paths", () => {
    expect(returnPath("/leads/hotel?hours=9-12")).toBe("/leads/hotel?hours=9-12");
    for (const value of ["//evil.com", "https://evil.com", "/\\evil.com", "/login", null]) expect(returnPath(value)).toBe("/");
  });
  it("sends a visitor to /login only when the deployment requires it", () => {
    expect(accessFor({ signedIn: false, loginRequired: false })).toBe("enter");
    expect(accessFor({ signedIn: true, loginRequired: false })).toBe("enter");
    expect(accessFor({ signedIn: false, loginRequired: true })).toBe("login");
    expect(accessFor({ signedIn: true, loginRequired: true })).toBe("enter");
    expect(accessFor({ signedIn: false })).toBe("login");
  });
  it("lets a guest into the workspace when login is not required", () => {
    expect(render(false, true, true, false)).toContain("Private dashboard");
    expect(render(false, false, true, false)).toContain("Private dashboard");
    expect(render(false, true, true, true)).not.toContain("Private dashboard");
  });
  it("offers the guest workspace from /login only when login is not required", () => {
    expect(render(false, true, false, false)).toContain("Continue as a guest");
    expect(render(false, true, false, true)).not.toContain("Continue as a guest");
    const open = render(false, false, false, false);
    expect(open).toContain("Sign-in hasn’t been set up yet");
    expect(open).not.toContain("Workspace data remains locked");
    expect(render(false, false, false, true)).toContain("Workspace data remains locked");
  });
});
