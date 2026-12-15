import { EditorShortcutHelp } from '../editor/editorCommands';

export interface ShortcutHelpModalProps {
  open: boolean;
  onClose(): void;
}

export function ShortcutHelpModal({ open, onClose }: ShortcutHelpModalProps) {
  return <EditorShortcutHelp open={open} onClose={onClose} />;
}
