import { lazy, Suspense } from "react";
import { createBrowserRouter, redirect, type RouteObject } from "react-router-dom";
import { AppShell } from "@/components/AppShell";
import { PublicSheetError, RouteError } from "@/routes/RouteError";
import { dataRedirectTarget } from "@/lib/nav";
import Login, { RequireLogin } from "@/routes/Login";

/** The navigation screens' chunks by path. The shell calls these on hover and focus so a click finds the code loaded. */
export const routeLoaders = {
  "/": () => import("@/routes/Today"),
  "/leads": () => import("@/routes/Leads"),
  "/radar": () => import("@/routes/Radar"),
  "/runs": () => import("@/routes/Runs"),
  "/lucy": () => import("@/routes/Lucy"),
  "/settings": () => import("@/routes/Settings"),
  "/about": () => import("@/routes/About"),
};

const Today = lazy(routeLoaders["/"]);
const Leads = lazy(routeLoaders["/leads"]);
const Radar = lazy(routeLoaders["/radar"]);
const Runs = lazy(routeLoaders["/runs"]);
const Lucy = lazy(routeLoaders["/lucy"]);
const Settings = lazy(routeLoaders["/settings"]);
const About = lazy(routeLoaders["/about"]);
const NotFound = lazy(() => import("@/routes/NotFound"));
const SheetPreview = lazy(() => import("@/routes/SheetPreview"));
const PublicSheet = lazy(() => import("@/routes/PublicSheet"));

const children: RouteObject[] = [
  { index: true, element: <Today /> },
  // One route with an optional id so the list stays mounted (and keeps its scroll) while selection changes.
  { path: "leads/:id?", element: <Leads /> },
  { path: "radar", element: <Radar /> },
  { path: "runs/:id?", element: <Runs /> },
  // Lucy, the experimental sales development agent. The shell titles it "Lucy · Daybook" like every nav screen.
  { path: "lucy", element: <Lucy /> },
  // A hotel's day sheet exactly as the hotel would see it, inside the app.
  { path: "sheet/:hotelId", element: <SheetPreview /> },
  { path: "settings", element: <Settings /> },
  // Settings replaced the Data screen and holds what it had in its Data section. Old links and bookmarks land there,
  // query string kept, without a history entry for /data.
  { path: "data", loader: ({ request }) => redirect(dataRedirectTarget(request.url)) },
  { path: "about", element: <About /> },
];

// The component gallery exists only in development builds; this branch is removed from production bundles.
if (import.meta.env.DEV) {
  const Kit = lazy(() => import("@/dev/Kit"));
  children.push({ path: "kit", element: <Kit /> });
}

// `notFound` lets the shell title the page (its effect runs after the page's, so the page cannot set it itself).
children.push({ path: "*", element: <NotFound />, handle: { notFound: true } });

// The pathless child keeps the shell (navigation, mode badge) on screen when a screen fails.
export const router = createBrowserRouter([
  { path: "/login", element: <Login />, errorElement: <RouteError standalone /> },
  // The page a hotel opens from a shared link. It stands alone: no app navigation, no session.
  {
    path: "/d/:token",
    element: (
      // The sheet's paper while its code loads, not a white flash.
      <Suspense fallback={<main className="min-h-dvh bg-paper" />}>
        <PublicSheet />
      </Suspense>
    ),
    // Its own error page: the app's offers "Go to Today" and talks about drafts, which mean nothing to a hotel.
    errorElement: <PublicSheetError />,
  },
  { path: "/", element: <RequireLogin><AppShell routeLoaders={routeLoaders} /></RequireLogin>, errorElement: <RouteError standalone />, children: [{ errorElement: <RouteError />, children }] },
]);
