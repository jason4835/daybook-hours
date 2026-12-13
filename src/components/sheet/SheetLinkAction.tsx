/**
 * "Add sheet link" in the outreach editor: puts the live share URL on its own line before the sign-off. Hidden once
 * the body already holds it, while the email is not a draft, and when there is no live link.
 */
import { Link2 } from "lucide-react";
import { insertSheetLink } from "./sheetText";

export function SheetLinkAction({ body, url, editable, onInsert }: { body: string; url?: string | null; editable: boolean; onInsert: (next: string) => void }) {
  if (!url || !editable || body.includes(url)) return null;
  return (
    <button
      type="button"
      data-action="add-sheet-link"
      onClick={() => onInsert(insertSheetLink(body, url))}
      className="inline-flex items-center gap-1 rounded text-[12px] font-medium text-sky-ink hover:underline"
      title="Puts the day sheet link on its own line before the sign-off"
    >
      <Link2 className="size-3.5" aria-hidden /> Add sheet link
    </button>
  );
}
