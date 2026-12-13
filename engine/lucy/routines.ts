/**
 * Standing instructions, run after each morning's crawl for the signed-in workspace. Template drafts only: this never
 * calls Claude and never sends anything.
 */
import type { LucyRoutine } from "../../shared/lucy";
import type { DraftBatch } from "./types";

export interface RoutinePorts {
  loadRoutines(): Promise<LucyRoutine[]>;
  saveRoutines(routines: LucyRoutine[]): Promise<void>;
  /** Best-ranked New York leads with no outreach record in the workspace, best first. */
  leadsWithoutDraft(): Promise<string[]>;
  prepareDrafts(ids: string[], opts: { max: number; deadlineMs: number }): Promise<DraftBatch>;
  countWithoutDraft(): Promise<number>;
  now(): Date;
}

/** A background function has minutes, not seconds: the whole batch runs in one go. */
const ROUTINE_DEADLINE_MS = 5 * 60_000;

/** Runs every saved routine once and records `lastRun`. Never throws: a failed routine is logged and left as it was. */
export async function runRoutines(ports: RoutinePorts): Promise<LucyRoutine[]> {
  let routines: LucyRoutine[];
  try {
    routines = await ports.loadRoutines();
  } catch (error) {
    console.error("Lucy routines could not be read:", error instanceof Error ? error.message : String(error));
    return [];
  }
  if (routines.length === 0) return routines;
  const updated: LucyRoutine[] = [];
  for (const routine of routines) {
    try {
      if (routine.action !== "prepare_drafts") {
        updated.push(routine);
        continue;
      }
      const ids = await ports.leadsWithoutDraft();
      const batch = await ports.prepareDrafts(ids, { max: routine.count, deadlineMs: ROUTINE_DEADLINE_MS });
      const remaining = await ports.countWithoutDraft();
      updated.push({ ...routine, lastRun: { at: ports.now().toISOString(), prepared: batch.prepared.length, remaining } });
      console.log(`Lucy routine ${routine.id}: prepared ${batch.prepared.length} drafts, ${remaining} leads without a draft`);
    } catch (error) {
      console.error(`Lucy routine ${routine.id} failed:`, error instanceof Error ? error.message : String(error));
      updated.push(routine);
    }
  }
  try {
    await ports.saveRoutines(updated);
  } catch (error) {
    console.error("Lucy routines could not be saved:", error instanceof Error ? error.message : String(error));
  }
  return updated;
}
