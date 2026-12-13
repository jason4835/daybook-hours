import type { Config } from "@netlify/functions";
import { KEYS, parseInventoryCsv, type Dataset } from "../../engine";
import type { InventoryStatus } from "../../shared/api";
import type { NapprInventory } from "../../shared/types";
import { netlify, type ApiHandler } from "./lib/app";
import { loadDataset, loadPrivateInventory } from "./lib/data";
import type { Deps } from "./lib/deps";
import { allowMethods, badRequest, HttpError, json, unauthorized } from "./lib/http";
import type { Session } from "./lib/session";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const PREVIEW_ROWS = 8;

const tooLarge = () => new HttpError(413, "too_large", "The two CSVs together must be under 5 MB.");

function offersOf(inventory: NapprInventory): number {
  return inventory.hotels.reduce((sum, hotel) => sum + hotel.offers.length, 0);
}

/** Says how Nappr's public listing was actually read in the crawl behind this dataset: live, or from a saved copy. */
function publicListingLabel(dataset: Dataset): string {
  const step = dataset.runs[0]?.steps.find((s) => s.id === "nappr");
  return step?.status === "done"
    ? "Nappr public listing, read with String Browser"
    : "Nappr public listing, from a saved copy of the page";
}

async function status(deps: Deps, session: Session): Promise<InventoryStatus> {
  const own = await loadPrivateInventory(deps, session);
  if (own) {
    const uploaded = Boolean(await deps.store.get<NapprInventory>(KEYS.inventoryPrivate));
    return {
      mode: "private",
      hotels: own.hotels.length,
      offers: offersOf(own),
      dateRange: own.dateRange,
      capturedAt: own.capturedAt,
      sourceLabel: uploaded ? "Your uploaded Nappr CSVs" : "Nappr CSVs from private-data/ (local dev)",
      preview: own.hotels.slice(0, PREVIEW_ROWS).map((hotel) => ({
        name: hotel.name,
        city: hotel.city,
        source: hotel.source,
        offers: hotel.offers.length,
        minPrice: hotel.fromPrice,
      })),
    };
  }
  const { dataset } = await loadDataset(deps);
  const demo = dataset.inventory;
  return {
    mode: "demo",
    hotels: demo?.hotels.length ?? 0,
    offers: demo ? offersOf(demo) : 0,
    dateRange: demo?.dateRange,
    capturedAt: demo?.capturedAt,
    sourceLabel: publicListingLabel(dataset),
  };
}

async function readCsvUpload(req: Request): Promise<{ hotels: string; rates: string }> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES) throw tooLarge();
  if (!req.headers.get("content-type")?.startsWith("multipart/form-data")) {
    throw badRequest("Send multipart/form-data with two files: hotels and rates.", "invalid_upload");
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw badRequest("The upload could not be read.", "invalid_upload");
  }
  const hotels = form.get("hotels");
  const rates = form.get("rates");
  if (!(hotels instanceof File) || !(rates instanceof File)) {
    throw badRequest("Both files are needed: hotels (nyc_hotels.csv) and rates (nyc_hotel_rates.csv).", "missing_file");
  }
  // Content-Length can be absent (chunked uploads), so the files themselves are measured too.
  if (hotels.size + rates.size > MAX_UPLOAD_BYTES) throw tooLarge();
  return { hotels: await hotels.text(), rates: await rates.text() };
}

export const handle: ApiHandler = async (req, { session, deps }) => {
  allowMethods(req, "GET", "POST");
  if (req.method === "POST") {
    if (!session.signedIn) throw unauthorized("Sign in with the passcode to upload Nappr’s inventory.");
    const files = await readCsvUpload(req);
    let inventory: NapprInventory;
    try {
      inventory = parseInventoryCsv(files.hotels, files.rates);
    } catch {
      // Never echo the parser's message: it may quote rows of the file.
      throw badRequest("Those files don’t look like Nappr’s hotels and rates exports.", "invalid_csv");
    }
    if (inventory.hotels.length === 0) throw badRequest("No hotels found in the hotels file.", "invalid_csv");
    await deps.store.set(KEYS.inventoryPrivate, inventory);
  }
  return json<InventoryStatus>(await status(deps, session));
};

export default netlify(handle);

export const config: Config = {
  path: "/api/inventory",
  // Takes CSV uploads (signed in only): 30 per minute per visitor IP.
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
