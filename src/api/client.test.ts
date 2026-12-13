import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { api, ApiError } from "./client";
import { keys } from "./hooks";

/** A fetch that never answers on its own and rejects with an AbortError when its signal fires, like the browser's. */
function hangingFetch() {
  return vi.fn((_url: string, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
    });
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("aborting the leads list", () => {
  it("passes the signal to fetch and rethrows the AbortError untouched", async () => {
    const fetch = hangingFetch();
    vi.stubGlobal("fetch", fetch);
    const ac = new AbortController();
    const p = api.leads({}, ac.signal);
    ac.abort();
    const e = await p.catch((x: unknown) => x);
    expect(fetch.mock.calls[0][1]?.signal).toBe(ac.signal);
    expect(e).not.toBeInstanceOf(ApiError);
    expect((e as Error).name).toBe("AbortError");
  });

  it("a cancelled leads query does not end in an error state", async () => {
    vi.stubGlobal("fetch", hangingFetch());
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = keys.leads({});
    const p = qc.fetchQuery({ queryKey: key, queryFn: ({ signal }) => api.leads({}, signal) }).catch(() => undefined);
    await Promise.resolve();
    await qc.cancelQueries({ queryKey: key });
    await p;
    const state = qc.getQueryState(key);
    expect(state?.status).not.toBe("error");
    expect(state?.error ?? null).toBeNull();
  });
});

