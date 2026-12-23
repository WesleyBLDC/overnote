/**
 * Links that open a note (docs/architecture.md section 8). Two forms mean the same thing, one for each way Overnote is
 * installed, and everything that reads links accepts both:
 * - `overnote://note/<id>`: Overnote.app opens it;
 * - `raycast://extensions/wesleybldc/overnote/toggle-notes?context={"id":"<id>"}` (percent encoded): the Raycast
 *   extension opens it. Notes written before the app had its own links carry this form.
 */
import type { NoteId } from "./types";

/** What runs the helper, and so what can open a link to a note. */
export type NoteLinkOpener = "app" | "extension";

const APP_PREFIX = "overnote://note/";
const RAYCAST_PREFIX = "raycast://extensions/wesleybldc/overnote/toggle-notes?";
/** Crockford base32: 26 characters, no I, L, O, or U. */
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/i;

export function noteLink(id: NoteId, opener: NoteLinkOpener): string {
  return opener === "app" ? APP_PREFIX + id : `${RAYCAST_PREFIX}context=${encodeURIComponent(JSON.stringify({ id }))}`;
}

const toNoteId = (value: unknown): NoteId | null =>
  typeof value === "string" && ULID.test(value) ? value.toUpperCase() : null;

/** The id in a launch context, which a link pasted through another URL can carry encoded more than once. */
function contextNoteId(context: string): NoteId | null {
  let text = context;
  for (let i = 0; i < 4; i++) {
    try {
      const parsed: unknown = JSON.parse(text);
      return toNoteId((parsed as { id?: unknown } | null)?.id);
    } catch {
      try {
        text = decodeURIComponent(text);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** The note a link opens, or null when it is any other link. */
export function noteLinkTarget(href: string): NoteId | null {
  const link = href.trim();
  const lower = link.toLowerCase();
  if (lower.startsWith(APP_PREFIX)) return toNoteId(link.slice(APP_PREFIX.length).replace(/\/?(?:[?#].*)?$/, ""));
  if (!lower.startsWith(RAYCAST_PREFIX)) return null;
  const context = /(?:^|&)context=(\{[^}]*\}|[^&]*)/.exec(link.slice(RAYCAST_PREFIX.length))?.[1];
  return context === undefined ? null : contextNoteId(context);
}
