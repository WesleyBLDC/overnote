import type { NoteStep } from "../session/session";
import { Icon, type IconName } from "./icons";
import { NotePosition } from "./NotePosition";
import { Tooltip } from "./Tooltip";

interface ToolbarProps {
  title: string;
  /** Where ⌘[ or ⌘] just landed, shown over the title for a moment. */
  step: NoteStep | null;
  stepVisible: boolean;
  onClose: () => void;
  onActions: () => void;
  onBrowse: () => void;
  onNew: () => void;
  /** The terminal drawer is open: the Terminal button shows as active. */
  terminalOpen?: boolean;
  onTerminal: () => void;
}

interface ToolbarButtonProps {
  icon: IconName;
  label: string;
  shortcut: string;
  onClick: () => void;
  anchor?: string;
  testId?: string;
  active?: boolean;
}

const keep = (event: React.MouseEvent) => event.preventDefault();

/** An icon button with a tooltip pill that names it and its shortcut. */
function ToolbarButton({ icon, label, shortcut, onClick, anchor, testId, active }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      className={`icon-button toolbar-button has-tooltip${active ? " is-active" : ""}`}
      aria-pressed={active}
      aria-label={label}
      data-anchor={anchor}
      data-testid={testId}
      onMouseDown={keep}
      onClick={onClick}
      tabIndex={-1}
    >
      <Icon name={icon} />
      <Tooltip label={label} shortcut={shortcut} />
    </button>
  );
}

/** The window's red dot, which minimizes (hides) the panel like ⌘M; shared by the top bar and the Settings header. */
export function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      className="close-button has-tooltip"
      aria-label="Minimize"
      data-testid="close"
      onMouseDown={keep}
      onClick={onClose}
      tabIndex={-1}
    >
      <span className="close-dot" data-testid="close-dot">
        <Icon name="close" />
      </span>
      <Tooltip label="Minimize" shortcut="⌘M" />
    </button>
  );
}

/**
 * Top bar: Close on the left, an empty middle that drags the window, and the icon buttons on the right, always shown.
 * The title fades into the middle only once the note's first line has scrolled away (useScrollEdges).
 */
export function Toolbar(props: ToolbarProps) {
  const { title, step, stepVisible, onClose, onActions, onBrowse, onNew, terminalOpen, onTerminal } = props;
  return (
    <header className="toolbar" data-testid="toolbar">
      <div className="toolbar-leading">
        <CloseButton onClose={onClose} />
      </div>
      <h1 className="toolbar-title" data-testid="title" title={title}>
        {title}
      </h1>
      <NotePosition step={step} visible={stepVisible} />
      <div className="toolbar-actions">
        <ToolbarButton
          icon="terminal"
          label="Terminal"
          shortcut="⌃`"
          testId="terminal"
          active={terminalOpen ?? false}
          onClick={onTerminal}
        />
        <ToolbarButton icon="notes" label="Notes" shortcut="⌘P" anchor="browse" onClick={onBrowse} />
        <ToolbarButton icon="actions" label="Actions" shortcut="⌘K" anchor="actions" onClick={onActions} />
        <ToolbarButton icon="newNote" label="New Note" shortcut="⌘N" testId="new-note" onClick={onNew} />
      </div>
    </header>
  );
}
