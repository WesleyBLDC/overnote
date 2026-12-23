import type { NoteStep } from "../session/session";
import { Icon } from "./icons";

/** How long the position stays after the last ⌘[ or ⌘]. */
export const NOTE_POSITION_MS = 1200;

/**
 * Where ⌘[ and ⌘] landed: "3 of 88", counted from the note edited last, in the middle of the top bar for a moment.
 * The ends read "Latest of 88" and "Oldest of 88", since a key then has nowhere to go. It stays mounted, so screen readers announce it.
 */
export function NotePosition({ step, visible }: { step: NoteStep | null; visible: boolean }) {
  const end = !step ? "" : step.position === 1 ? "Latest" : step.position === step.total ? "Oldest" : "";
  return (
    <div className="note-position" role="status" data-testid="note-position" data-visible={visible} data-end={end}>
      {step ? (
        <>
          <Icon name="back" />
          <span>
            {end || step.position} of {step.total}
          </span>
          <Icon name="forward" />
        </>
      ) : null}
    </div>
  );
}
