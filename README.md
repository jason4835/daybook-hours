# Daybook

**Hotels sell day rooms by the hour. Daybook reads which hours every hotel in the New York area sells by the day,
shows the hours Nappr misses, and hands each hotel a one-page sheet of its own daytime hours.**

Built at EEG/HACK (NYU, December 11-13, 2026) with and for Jared Lerner, Founder & ZzZEO of
[Nappr](https://nappr.io), which books hotel rooms by the hour.

**Live site:** https://daybook-nappr.netlify.app/ (hosted by a teammate; open it as a guest, no sign-in needed. Signing in is only for Nappr team members, who also see the private data).

**About this repository.** The live site runs the team's private working repository. This repository is the same
application with the sensitive corporate information taken out: Nappr's private inventory and partner details, hotel
staff contact details (placeholder people are used instead), the supplier behind each Nappr hotel, and saved copies
of other sites' pages. Everything else, the crawl, hotel matching, scoring, the market clock, the day sheet, Lucy and
the interface, is the code the live site runs. The bundled dataset here has the same numbers, ranks and hours.

Jared's hope for the project: tools that help Nappr find hotels it does not carry yet, sign more hotels directly and
decide where to expand from data rather than guesswork.

## Why hours

In day-use the hour is what is sold. Lead finders compare hotels and rate shoppers compare prices; nothing we could
find compares the hours each site sells a day room. Daybook does, and everything else in it is built on that.

From public listings read on December 12: 275 hotels in the New York area matched from 479 listings on six sites,
270 of which list hours, plus 13 hotels in the priority zones that no day-use site lists
yet. "The New York area" is the city and what the sites list around it: 52 of the 288 hotels are in New Jersey.

- At 8am, 86 hotels in the New York area sell a day room somewhere. Nappr's public page shows 16 of them. Inside New
  York City alone it is 68, and Nappr shows 13.
- At 10pm, 40 hotels sell a day room somewhere. Nappr's public page shows 4 of them. At 1pm, its best hour, it shows
  79 of 267.
- Near LaGuardia at 10am, 18 hotels sell a day room. Nappr's public page shows 3 of them.

These are counts of listings, not bookings, and they are about day stays: after check-in time a room is usually sold
by the night. Every figure in the app says which sites it read and when. "New York" here is what the sites' New York
pages list: the five boroughs plus about 60 hotels in New Jersey, Long Island and Westchester, so the clock's
whole-market row is labelled "New York area".

## The three things that are new

**1. Market clock.** Each zone by each hour from 6am to midnight: how many hotels sell a day room that hour on any
site, and how many of them Nappr shows. Drag across a stretch of hours and the whole app follows. Brush 6pm to 10pm
and the leads list becomes the 81 hotels that would fill those hours (70 not on Nappr, 11 already on it), the map
keeps only the hotels that sell those hours, and a lead's day strip and Radar's Hours tab show the same band.

**2. Day sheet.** A lead does not end in a generic email. It ends in one page about the hotel's own listings, written
for its general manager: the hours each site sells their day rooms, the hours no site sells by the day, and what
hotels within 800 m sell at those hours. Everything on it is something the manager can check on the linked listing.
At the bottom is a blank strip, "Which hours would you open?". The manager marks hours and presses Send, and the
answer arrives on the lead as hours, the same unit as the clock. Opening the page records nothing; there is no
tracking, and only a signed-in person can create or see a link.

**3. Supplier trace.** A view of Nappr's own listings against the sites that carry the same hotels. It concerns
Nappr's partner relationships, so it is shown only after sign-in and never to guests. Which site supplies a hotel is
read from the provider code in Nappr's hotel links, and only when the deployment maps those codes to platforms
(`DAYBOOK_NAPPR_PROVIDERS`); without a mapping a hotel is simply "on Nappr via an aggregator".

## Lucy, the sales assistant

A sales development assistant on top of the desk. Type something as broad as "book me meetings" and she writes a
short plan you can read, runs it one step at a time with the same tools the screens use, and stops at your approval.

- **What she does.** Ranks New York leads (by segment, by hours, with no draft yet), looks up decision-makers,
  prepares outreach drafts in bulk into the approval queue, reads the market clock, ranks 20 US metros by how many
  hotels sell day rooms there against how many Nappr's public page shows, lists the hotels on another city's day-use
  pages, saves a routine that prepares drafts after each morning's crawl (signed-in workspace only), and reports
  where the pipeline stands.
- **What she answers today.** "What are the best markets to target in the US for our outreach?": Los Angeles first,
  where Dayuse lists 275 hotels by the day and Nappr's public page shows 41. "Find the top 20 prospects in
  Philadelphia": 47 hotels from four day-use sites, ranked and checked against the 4 on Nappr's Philadelphia page.
  "Prepare 100 outreach emails every morning": 100 template drafts now, each built from that hotel's own listings,
  and a routine after each crawl once signed in.
- **Why she is not another AI sales bot.** She never sends anything: every draft waits in the approval queue for a person,
  as Jared asked. Her evidence is the hours data Daybook already collected, not a prompt. Her plan is fixed before
  the first step runs, so nothing she reads on a web page can change what she does. Every table says how it was
  read: live through String, from a page saved on a stated date, or from the crawl's dataset. And she works with no
  model at all: a rule-based planner covers the common requests, Claude plans the rest when the hosting allowance
  permits (one call for the plan and one for the closing note; reading a decision-maker search adds one per hotel,
  five at most, all under the same cap), and each answer says which one planned it.
- **Limits.** Market figures come from each site's public city page, read on December 12, 2026 with a local Chrome. A city scan reads
  live through String Fetch where it can (keyless on the live site, within String's daily allowance) and otherwise
  uses those saved pages, labelled as saved. Leads, drafts and
  decision-makers exist for New York only.

## What Jared asked for, and the rest of the desk

**Leads.** One record per hotel across six sources, ranked on his three signals in his order: evidence the hotel
already sells daytime stays (45 points), location in his priority zones of Midtown, Penn Station, the Financial
District, JFK and LaGuardia (30), and how likely a direct relationship is (25). Every point has a reason and every
reason a source link. Each lead is labelled **not on Nappr** (sign: 195 hotels that sell a day room elsewhere, 75 of
them in priority zones, and 13 that no day-use site lists yet) or **on Nappr** (convert to a direct deal: 80), with decision-makers found on public pages for the top 25 leads (16 people at 12 hotels; 9 with a business email that String Enrich or Hunter marked verified), an outreach draft, and CSV
export.

The Leads screen opens on the highest-ranked hotel that is not on Nappr. From 1280 px wide the list and the open lead sit
side by side. A row is short: rank, name, score, the Nappr badge and a chip per site; hovering any part of it explains
that part. The open lead shows its hours on a day strip ("Where it sells daytime stays") and its score as a ledger
under "Why it ranks here": every point, the reason for it and its source.

**Radar.** Clock, hours, like-for-like prices, coverage and a map. Prices are compared only between stays of the same
length. In the public demo there are 38 like-for-like comparisons (one per hotel and competing site, across 29
hotels): Nappr's price is at least 5% above the competitor's in 5, within 5% in 8 and lower in 25. Different stay
lengths are marked as such and never ranked.

**Today.** A working screen for Nappr's own staff: three counts, then the hotels to act on, replies from hotels
(signed in), drafts waiting for approval, the hours to fill, and what changed since the last crawl. Each "Hours to
fill" row is one hour: how many of the hotels selling a day room then Nappr's public page shows (at 10pm, 4 of 40),
with a link to the hotels that would fill the stretch around it. The chart itself is Radar's Clock tab; Today has no
chart. The weekly brief and the crawl schedule are on Runs.

**Settings.** Account and sign-in, the sender profile used in drafts, preferences, Lucy's routines, connections and
the data in use. It replaced the old Data screen, and `/data` links open its Data section.

**A person approves every email.** Jared asked that nothing go out without a human's approval. The app drafts, a
person edits and approves, and approving builds the email from exactly the approved text. In the demo that email is
a preview: it is shown on the lead and nothing leaves the app. With live sending switched on (`DAYBOOK_EMAIL_MODE=live`,
`RESEND_API_KEY`, `DAYBOOK_MAIL_FROM`), approving sends it through Resend, only for a signed-in person, only to an
address the hotel publishes or an email finder verified (never a guessed one), and only once per hotel: the send is
recorded apart from the draft, so no regenerated or reopened draft and no second tab can send a second one. A real send
is never one click: the button reads "Approve and send email", and the server refuses to send until the person
confirms in a dialog that names the recipient. If Resend does not confirm a send (a timeout, a server error, an unreadable answer),
nothing more goes to that hotel until a person checks Resend and records whether it went out. Drafts are written from
public listings only, even when signed in. "Open in Gmail" still opens it in the
person's own mail. A day-sheet link is created by a signed-in person and pasted into their own email.

### Each requirement and where it is

| Asked for | Where Daybook does it | Screen |
| --- | --- | --- |
| Available windows and durations, compared with Nappr | Market clock: every hour, every zone, market against Nappr | Radar → Clock |
| Acquire more direct hotel partners | Day sheet: a one-page summary of a hotel’s own hours, in each lead | Leads |
| Hotels on Nappr at a higher price than elsewhere | Radar → Prices, and the supplier trace after sign-in | Radar → Prices |
| Hotel name, address, brand and rating | Lead header | Leads |
| Decision-maker’s name and title (GM, Director of Sales, Director of Revenue) | Decision-makers, Find decision-makers | Leads |
| Business email and LinkedIn profile, where available | Decision-maker cards, with how each email was found | Leads |
| Existing day-use platform presence | A chip per site on every row; the lead's day strip | Leads |
| Lead score and explanation | Three-signal score; “Why it ranks here” lists every point with its reason | Leads |
| Personalized outreach email | Outreach editor: Write draft, edit, Regenerate | Leads |
| Source links for the information | Sources under each lead, each reason and contact | Leads |
| CSV export usable for email and LinkedIn outreach | Leads → Export CSV | Leads |
| Human approval of emails, nothing sent automatically | Approve / Skip / Mark as sent. Approving builds the email from the approved text; in the demo it is a preview and nothing is sent | Leads |
| Distinguish “on Nappr through an aggregator” from “not on Nappr at all” | Nappr chip on every row ("on Nappr via an aggregator"; which one is shown only to a signed-in private deployment), segment filter, map colours | Leads |
| Hotels selling day-use directly on their own site | “Hotel direct” presence, +15 evidence points | Radar → Coverage |
| Priority zones: Midtown, Penn Station, FiDi, JFK, LaGuardia | Zone filter, map outlines, location signal | Radar → Map |
| Deprioritize poorly rated properties and motels | Quality gate on the score, marked “below the bar” | Leads |
| Which hotels competitors list that Nappr doesn’t | Leads, “Not on Nappr” in the priority zones (linked from Radar → Coverage) | Leads |
| Pricing by window, compared with Nappr | Radar → Prices | Radar → Prices |
| Available windows and durations, hotel by hotel | Radar → Hours, day strips | Radar → Hours |
| Daily updates, alerts, weekly summary | Today: what changed since the last crawl; Runs: the schedule and the weekly brief | Today, Runs |

## How it uses String

Every request Daybook's crawl and Lucy make to a booking site, a search engine or Google Hotels goes through
[String](https://usestring.ai)'s client in `engine/string/client.ts`. It makes four kinds of call:

| Call | What Daybook uses it for | Needs a key? |
| --- | --- | --- |
| **Fetch** | Dayuse (5 listing pages, plus hotel pages for priced windows), DayBreakHotels, ResortPass day rooms, hotels' own sites | No: String allows keyless Fetch up to a daily allowance |
| **Search** | Decision-makers (general manager, director of sales or revenue) from public results, and day rooms sold on hotels' own sites. Claude reads the results and says who holds each role at this hotel now; a person is kept only if the result it links to names them (rules read the results when Claude cannot) | No, though without a key only the query and a few filters are accepted |
| **Browser** (String's stealth Chromium over CDP, driven with Playwright) | The three sources that do not render without a real browser: HotelsByDay (cookie wall, results over seven pages on December 12), BYHOURS (bot firewall; hotels load as you scroll) and Nappr's own public New York page. It loads each listing and reads it; it makes no decisions. Images, video and fonts are not loaded | Yes |
| **Site integration** (`googlehotels/search`, `googlehotels/hotel`) | Hotel attributes and hotels no day-use site lists yet; tonight's nightly rates for the day sheet | Yes |

**What ran live, and from where.** On December 12 the team ran six crawls from a laptop with a String key. The first
made every call live (38 Fetch, 24 Search, 6 integration and 3 Browser calls). String calls are cached per day, so the
five after it answered many Fetch, Search and integration calls from that cache, made the new ones live, and each
opened three new Browser sessions, one per browser source: 18 Browser sessions in all. The bundled dataset is the last
of those crawls: 97 calls, of which 93 came from the cache, 3 were live Browser calls (HotelsByDay 94 listings,
BYHOURS 12, Nappr 80) and 1 was a live Google Hotels search that failed (HTTP 422); the Google step used the cached
answers to the other 17. `googlehotels/hotel` has not run for the bundled dataset, so no day sheet shows tonight's
rate.

**What the live site does.** The deployed site has no String key, and its scheduled crawl is paused for judging, so
it serves the bundled dataset with its date. Without a key, a crawl would read the three browser sources from public
pages saved on December 11 (not included in this repository; see "Saved pages") and label them as saved, keep the earlier Google details with the date they were read, and
never replace a dataset built with a key. Lucy's city scans use keyless Fetch where String allows it and otherwise the
saved pages, labelled as saved.

**What a judge can click.** Runs lists the crawls, the six from December 12 among them. Open one and each step shows its calls: surface, target, status,
time, credits, and whether the call was live or came from cache. A step that could not run says why. Listings parsed
from a saved page carry `via: "saved"` through the API, and About's source table is built from that field. String's
watch and replay links open the recorded session from its id alone, so they are kept from guests and a guest sees no
replay for a Browser step.

Lucy uses the same client: Fetch for a city scan (Dayuse, DayBreakHotels, ResortPass) and Search for decision-makers,
with a credit budget per step and the cost shown beside it. The US markets snapshot she ranks metros from
(`engine/markets/snapshot.json`) is different: it was read on December 12 with a local Chrome, not through String,
and her markets table gives the date it was read.

Business emails come from **String Enrich** (optional, `STRING_ENRICH_KEY`, a key separate from the Web Access one):
each decision-maker found is looked up once, by LinkedIn profile when the search found one and by name and hotel
otherwise. An address is used only when it is on the hotel's own domain, and marked verified only when Enrich marked it
verified. Everything else stays labelled unverified and is never sent to.

The Playwright code that drives String Browser was also checked against all three sites with a local Chrome
(`npx tsx scripts/browser-check.ts`): on December 12, HotelsByDay 94 listings across 7 pages, Nappr 80, BYHOURS 12.

Five things the crawl taught us:

- Dayuse's default sort is personalised per visitor, so separate page fetches overlap (190 of 235 hotels on the first
  run). Sorting by distance makes the pages a clean partition.
- Nappr's public page lists what is left of *today*. An evening crawl saw 10 hotels where the next morning has 68, so
  the crawl asks for tomorrow's stay date. If any source (every day-use site, Nappr, Google Hotels) suddenly returns
  under half its listings the previous read is kept, for at most two crawls in a row or three days, and the step says
  so. When some pages of a multi-page site fail to load, the hotels those pages listed last time are carried forward
  for at most three days, marked as carried. A whole crawl that comes out clearly worse than the dataset being shown
  (built without a key over one built with a key, nothing from a source the shown one has, or over 20% fewer leads,
  contacts or sendable emails) is saved as a run but not shown, and its last step says why.
- Comparing "from" prices across sites compares stays of different lengths. The first version flagged about 20 hotels
  as priced higher on Nappr; like-for-like, it is 5 in the public demo.
- With a key, String Fetch passes a site's own response headers through. DayBreakHotels sends a 20 KB security
  policy, which Node's built-in `fetch` rejects (its limit is 16 KB), so String calls use a small transport of their
  own with room for large headers.
- String Search returns some results as its own redirect link, which expires within a day. The client follows each
  one hop to the real address when the search runs, and a contact is never sourced to a link that could not be
  resolved.

## How it uses Netlify

- **Functions** (modern `Request`/`Response` API), 29 in all: 24 serve the API under `/api/*`, and the other five are
  the background crawl and the four scheduled functions.
- **Background function** for the crawl, started by a signed internal call.
- **Scheduled functions**: the daily crawl (6:00am New York time when the deployment's `DAYBOOK_DAILY_CRAWL` switch is
  on; it is paused on the live site during judging), the Monday brief, the hourly pass over day-sheet follow-ups, and
  an hourly job for reporting partnership stage changes to Whop. That reporting is off unless Whop keys are set, they
  are not set on the live site, and it has never sent a request. Daybook is not entered in a Whop track.
- **Blobs** for the dataset, snapshots, runs, contacts, each visitor's drafts and approvals, day-sheet links, replies
  and follow-ups. Reads are strong where a visitor reads back what they just wrote and eventual for the daily dataset;
  the partnership pipeline and the follow-ups use Blobs' conditional writes (`onlyIfNew`, `onlyIfMatch`), so two
  writers cannot overwrite each other.
- **Follow-ups that wait days.** Sharing a day sheet starts a sequence: three days without a reply and a reminder is
  written into the approval queue; once a person marks it sent, seven more days and a last note. Daybook never sends
  either: a person approves the note and sends it from their own mail. A reply from the hotel, a withdrawn link or the
  lead moving past Contacted stops it, and the lead's day-sheet card says what comes next ("Next: a reminder goes into
  your approval queue on Dec 16, unless the hotel replies first"). The waits are due dates in Blobs, moved on by a
  scheduled function every hour and whenever the sheet, Today or Runs is opened. `DAYBOOK_FOLLOWUP_DEMO=1` makes the
  waits minutes for a demo.
- **Edge Function for shared links.** When a day-sheet link is pasted into an email, Slack or a text message, the app
  showing it reads the page's head before anyone opens it. `netlify/edge-functions/day-sheet-preview.ts` puts the
  sheet's own title, hours and a card image into the head of `/d/<token>`, and draws that card (a 1200 x 630 PNG of
  the hotel's day, 6am to midnight) at `/d/<token>/card.png`. Only what the public page shows goes in: the hotel's
  name, the date its listings were read, and the hours. The page stays `noindex` and cookieless, and any error
  bypasses the function, so the sheet always loads.
- **CDN cache tags and purge.** The card is cached on Netlify's CDN under a tag derived from the link (never the link
  itself). Withdrawing a link purges that tag, so its card disappears at once instead of when the cache expires.
- **A deploy that checks itself.** A local build plugin (`plugins/deploy-check`) runs after `npm run build` and before
  anything is published. It checks the dataset the deploy ships (hotels and leads present, sources read, no partner-terms
  field) and calls the real API handlers as a guest, looking for any decision-maker's full name, email or profile
  link; as a control it asks as a signed-in member, who does see them. A failure fails the build. The result is
  written to `.netlify/blobs/deploy/`, which Netlify uploads into that deploy's own Blobs store, and Runs shows it
  under "This deploy": when and from which commit it was built, the dataset it serves, and each check. A deploy
  preview shows its own record, and a rollback brings back the record of the deploy it returned to.
- **AI Gateway** for outreach drafts and for reading decision-makers from search results with Claude
  (`claude-opus-5-5`), with no API key in the project. A draft that breaks a rule gets one more try that names the
  rule; a template is the fallback. Claude is on for the live site. Calls are capped so visitors cannot spend the
  hosting allowance: guests share a small daily number of calls, and signed-in work keeps the rest; past the cap a
  draft comes from the template and says so.
- **Streamed responses** (server-sent events) for drafts: the connection stays open while Claude writes and the text
  is checked against the tone and privacy rules, and only a draft that passes is delivered. Otherwise the template is.
- **One unit of work per call** for Lucy: the browser asks for the next step until the turn is done, so a long plan
  never outlives a function, and a guard stops two calls running the same step. Her routine runs at the end of the
  scheduled crawl.
- **Limits that hold in Blobs**: the AI budget, guest lookups and live scans, and sign-in attempts are counted with
  compare-and-set, so parallel requests cannot pass a cap. Sign-in attempts: 5 per address (an IPv6 address by its
  /64) and 50 wrong ones from everyone per 15 minutes; that second fence never holds a browser that signed in within
  the last 180 days, so guessing cannot lock the team out. Every API route also declares a Netlify rate limit, but
  Netlify applies only a few code-based rules per project (2 on Free and Personal, 5 on Pro), so the counts in Blobs
  are what hold. The link-preview edge function has its own rate limit.

Considered and left out: **Async Workloads**, whose `step.sleep` would hold each follow-up's wait in place of the
hourly pass (the sequence logic is written so it would move over unchanged), but it needs the extension installed and
a package this build does not include yet; **Netlify DB**, because the data is a document written once a day and read
whole, which Blobs already fits; and **Image CDN**, which transforms images that exist, while the card has to be drawn
first.

The optional email finder, **Hunter** (`HUNTER_API_KEY`), is asked once per decision-maker during the crawl; its
address is used only when it is on the hotel's own domain, and marked verified only when Hunter confirmed the mailbox.
Everything else stays labelled unverified and is never sent to.

## Privacy

- Jared shared raw inventory and rate files as private. They live in `private-data/` (gitignored), are never written
  to the seed, the client bundle, logs or tests, and reach a response only after sign-in.
- Guests (anyone not signed in; the live site does not require sign-in) see publicly listed hotels, prices and hours
  only. Decision-makers' names, emails and profile links are masked, and so is which site supplies each of Nappr's
  hotels. Nappr's side of every comparison is its public New York page, and the screens say so. Each guest's drafts
  and approvals stay in a workspace of their own, and guests' Claude calls and live lookups are capped.
- A day sheet is always built from public listings, even for a signed-in user, because it leaves the building.
- A day-sheet link's token is returned only to a signed-in session. The public day-sheet routes read and set no
  cookies and are marked `noindex`.
- No partner-terms or partner-rate field is stored; payloads are scrubbed of such fields before anything is saved.
- Tests check that no unauthenticated route returns private data, a share link, or anything that names or singles
  out a partner.

## Workspace access

By default the workspace is open to guests: public listings only, hotel staff masked, and Claude calls and live
lookups capped. The team signs in at `/login` (or under Settings) with `DAYBOOK_LOGIN_EMAIL`, `DAYBOOK_PASSWORD` and
`DAYBOOK_SESSION_SECRET`. Set `DAYBOOK_REQUIRE_LOGIN=1` to require sign-in for every screen and data API; without the
three sign-in settings that locks everyone out. Shared hotel day sheets stay open to their recipients either way.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173 (functions and Blobs are emulated by @netlify/vite-plugin)
npm test
npm run crawl -- --fallback   # a real crawl into .local-store/ (keyless without STRING_API_KEY)
```

Environment variables are listed in `.env.example`. Sign-in needs `DAYBOOK_LOGIN_EMAIL`, `DAYBOOK_PASSWORD` and
`DAYBOOK_SESSION_SECRET`; share links and "Run now" need a signed-in person. `STRING_API_KEY` is optional: without it
Fetch and Search run keyless and the browser sources use saved pages (see "How it uses String"); the live site runs
without one. `DAYBOOK_REQUIRE_LOGIN=1` puts the whole workspace behind sign-in; unset, as on the live site, guests see
the public demo. The `DAYBOOK_AI_*` variables change the cap on Claude calls. `DAYBOOK_DAILY_CRAWL=0` pauses the 6am
crawl (and Lucy's morning routines after it) and keeps the data as it is; Today and Runs then say "Daily crawl
paused", and a signed-in person can still start a crawl from Runs. A crawl without `STRING_API_KEY` never replaces a
dataset built with one.

## Saved pages

The parser tests and the keyless crawl were built against saved copies of each site's public New York page. Those
copies are other people's content, so this repository does not include them: the tests that need one skip themselves
when the file is missing, and a keyless crawl without them says the step could not run. To capture your own, save each
site's public New York listing page under the file names listed in `scripts/crawl.ts` (in `fixtures/`);
`npx tsx scripts/markets.ts` writes the other cities' pages into `fixtures/markets/`, and
`npx tsx scripts/browser-check.ts` checks the browser-driven sites against a local Chrome before you do.

## Layout

| Path | What |
| --- | --- |
| `engine/` | String client, one adapter per source, hotel matching, scoring, the market clock, day sheets, radar, contacts, outreach, the crawl pipeline, Lucy (`engine/lucy`) and the US markets snapshot (`engine/markets`) |
| `netlify/functions/` | API, background crawl, scheduled functions |
| `src/` | React interface: Today, Leads, Radar, Runs, Lucy, the public day sheet, Settings, About |
| `shared/` | Types, the HTTP contract and the hour maths shared by all three |
| `seed/seed.json` | The public dataset the app serves until its first crawl |
| `fixtures/` | Not included: saved copies of third-party pages are not redistributed (see "Saved pages") |

## History

Daybook was built at EEG/HACK (NYU) on December 11 to 13, 2026 by a team of four. The working repository stays
private, because its early history contains the client's private details and hotel staff contact details. This
repository starts from a single commit of the cleaned code, which is why it has no earlier history. The private history has about 170 commits and 25 merged
pull requests.

## Tracks

- **Peri (forward deployed):** built from Jared Lerner's written requirements for Nappr; the table under “Each requirement and where it
  is” above maps each one to where the app does it.
- **Best Use of String:** Fetch, Search, String Browser and the Google Hotels integration in one pipeline, with every
  call listed on Runs. The bundled dataset comes from crawls run from a laptop with a key on December 12 (see "What
  ran live, and from where" above). The deployed site has no key: without one it can use keyless Fetch and Search,
  and its browser sources fall back to saved pages, labelled as saved. Lucy plans and runs String calls on request,
  with each step's cost beside it.
- **Netlify:** functions, a background function, scheduled functions, Blobs, AI Gateway, streaming and rate limits.
- **Vert (UI/UX):** one time-of-day strip used wherever hours are read (the clock, a lead's hours, Radar's Hours tab,
  the day sheet and the reply), a brush that every screen follows, a keyboard-first desk (`j`/`k`, `a` approve, `s`
  skip, `h` clock, `⌘K`), and a public page designed for a hotel manager's phone.
