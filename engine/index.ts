/**
 * The engine's public API.
 * Functions and scripts import from here; the UI imports only from ../shared.
 */
export * from "./types";
export { MemoryStore, FileStore } from "./store";
export { createStringClient } from "./string/client";
import type { Dataset, PipelineDeps, PipelineOptions } from "./types";

/**
 * The crawl pipeline (and with it every site adapter and the HTML parser) is loaded only when a crawl runs,
 * so the read endpoints that import this file stay light.
 */
export async function runPipeline(opts: PipelineOptions, deps: PipelineDeps): Promise<Dataset> {
  const pipeline = await import("./pipeline");
  return pipeline.runPipeline(opts, deps);
}
export { resolveHotels, parseNapprProviders, assignZone, normalizeName } from "./resolve";
export { scoreLead, buildLeads } from "./score/score";
export { buildRadar, diffSnapshots, buildBrief, withCurrentLeads } from "./radar";
export { parseInventoryCsv } from "./inventory/csv";
export { exportLeadsCsv } from "./export/csv";
export { findContacts, lookupContacts, normalizeTitle } from "./contacts/find";
export { createEmailFinder, type EmailFinder } from "./contacts/finder";
export { draftOutreach, templateOutreach } from "./outreach/draft";
export { budgetedLlm, createLlm, LlmBudgetError, type LlmUsage } from "./llm";
export { hotelHours, buildClock, fillsHours } from "./clock";
export { buildDaySheet } from "./sheet";
export * from "./lucy";
