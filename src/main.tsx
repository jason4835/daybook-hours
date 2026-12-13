import "@fontsource-variable/archivo/wdth.css";
import "./styles.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as RTooltip from "@radix-ui/react-tooltip";
import { RouterProvider } from "react-router-dom";
import { Toaster } from "sonner";
import { publicSheetQuery, shouldRetry } from "@/api/hooks";
import { router } from "./router";
import { trackPressOrigin } from "@/lib/pressOrigin";

trackPressOrigin();

const queryClient = new QueryClient({
  defaultOptions: {
    // A short default stale time: a focus or remount within 30s reuses the cache instead of refetching.
    queries: { retry: shouldRetry, refetchOnWindowFocus: true, staleTime: 30_000 },
    mutations: { retry: false },
  },
});

// Start the first screen's main request alongside its code chunk instead of after it.
{
  const token = /^\/d\/([^/]+)/.exec(location.pathname)?.[1];
  if (token) {
    let t = token;
    try {
      t = decodeURIComponent(token);
    } catch {
      // A malformed link: let the page itself report it.
    }
    void queryClient.prefetchQuery(publicSheetQuery(t));
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RTooltip.Provider delayDuration={250} skipDelayDuration={100}>
        <RouterProvider router={router} />
        <Toaster
          position="top-center"
          offset={20}
          toastOptions={{
            className: "!font-sans !rounded-[10px] !border-line !text-ink !text-[13px]",
          }}
        />
      </RTooltip.Provider>
    </QueryClientProvider>
  </StrictMode>,
);
