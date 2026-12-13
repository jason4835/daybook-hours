import type { Config } from "@netlify/functions";
import { z } from "zod";
import { draftOutreach, KEYS } from "../../engine";
import type { DraftDoneEvent } from "../../shared/api";
import { netlify, type ApiHandler } from "./lib/app";
import { findLead, loadPublicView, loadSender, loadView } from "./lib/data";
import { allowMethods, badRequest, conflict, readJson } from "./lib/http";
import { primaryContact } from "./lib/rows";
import { alreadySentText, loadSendRecord } from "./lib/sends";
import { buildPublicSheet } from "./lib/sheets";
import { shapeSuppliers, suppliersVisible } from "./lib/suppliers";
import { conditional } from "./lib/whop";
import type { DaySheet, OutreachDraft } from "../../shared/types";

const DraftRequest = z.strictObject({ contactId: z.string().min(1).max(200).optional() });

const encoder = new TextEncoder();

/** One Server-Sent Event. JSON data never contains a raw newline, so one `data:` line is enough. */
function sseEvent(event: "delta" | "done" | "error", data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export const handle: ApiHandler = async (req, { params, session, deps }) => {
  allowMethods(req, "POST");
  const { contactId } = await readJson(req, DraftRequest);
  // A draft goes to the hotel, so it is written from public listings only, even when signed in (as the day sheet is):
  // nothing from Nappr's private inventory (its windows, which hotels it has) may reach it.
  const [view, sender] = await Promise.all([loadPublicView(deps, session), loadSender(deps, session.workspace)]);
  // Validation and lookups fail as plain JSON errors; only a draft that can actually be written becomes a stream.
  const found = view.leads.find((candidate) => candidate.id === params.id);
  if (!found) {
    findLead(await loadView(deps, session), params.id);
    throw conflict("This hotel is known only from Nappr's own inventory, not from public listings, so Daybook writes no outreach for it.", "not_public");
  }
  const lead = shapeSuppliers(found, suppliersVisible(deps, view.mode));
  const contact = contactId ? lead.contacts.find((c) => c.id === contactId) : primaryContact(lead);
  // For a guest the view is masked, so `contactId` must be the opaque id it was shown; a raw id matches nothing.
  if (contactId && !contact) throw badRequest(`Lead “${lead.id}” has no contact “${contactId}”.`, "unknown_contact");
  // The hotel's own day sheet, always from the public dataset (as GET /api/sheet/:id builds it), for its facts. A draft
  // never carries the share link on its own: a person adds it in the editor ("Add sheet link") if they want it.
  const sheet = await buildPublicSheet(deps, lead.id);
  const sheetOptions: { sheet?: DaySheet } = sheet ? { sheet } : {};
  // Once Daybook has sent this hotel its one email, no new draft replaces the record of it (lib/sends.ts).
  const store = conditional(deps.store);
  const key = KEYS.outreach(session.workspace, lead.id);
  const [existing, sendRecord] = await Promise.all([
    store.getVersioned<OutreachDraft>(key),
    session.signedIn ? loadSendRecord(deps, session.workspace, lead.id) : null,
  ]);
  if (sendRecord?.state === "sent" || existing?.value.delivery?.status === "sent") {
    const to = sendRecord?.state === "sent" ? sendRecord.to : existing?.value.delivery?.to;
    throw conflict(`${alreadySentText(to)} Write any follow-up in your own mail.`, "already_sent");
  }

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const draft = await draftOutreach(lead, contact ?? null, sender, {
          llm: deps.llm(session.signedIn ? "member" : "guest"),
          onDelta: (text) => controller.enqueue(sseEvent("delta", { text })),
          onFallback: (reason) => console.warn(`Draft for ${lead.id} used the template: ${reason.slice(0, 500)}`),
          ...sheetOptions,
        });
        // A regenerated draft starts over as "draft": approval always applies to the text the human saw. Written only
        // over the record read above, so an approval, a send or Lucy's draft made meanwhile is never overwritten.
        const written = existing ? await store.setIfVersion(key, draft, existing.version) : await store.setIfAbsent(key, draft);
        if (!written) {
          controller.enqueue(
            sseEvent("error", { code: "draft_changed", message: "This lead's outreach changed while the draft was being written. Reload to see it." }),
          );
          return;
        }
        controller.enqueue(sseEvent("done", { outreach: draft } satisfies DraftDoneEvent));
      } catch (error) {
        console.error("Draft failed:", error instanceof Error ? error.message : String(error));
        controller.enqueue(sseEvent("error", { code: "draft_failed", message: "The draft could not be written." }));
      } finally {
        controller.close();
      }
    },
  });

  return new Response(body, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
};

export default netlify(handle);

export const config: Config = {
  path: "/api/leads/:id/draft",
  // Each draft is a Claude call through the AI Gateway: 10 per minute per visitor IP.
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
