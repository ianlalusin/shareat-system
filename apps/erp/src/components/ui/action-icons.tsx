/**
 * Action icons — T-448 (Ian, 2026-10-22: "instead of text use white icon on red or black button. on hover
 * display button name"). Original line art, the same idiom as `shell/icons.tsx`: 24x24, stroke 1.75,
 * round caps. No hooks, no client directive: `Button` (a server-safe component) draws these.
 *
 * `actionIconFor` maps a button's own words to an icon, so every existing `<Button>Save</Button>` turns
 * into an icon button without each caller changing. Words it does not know keep their text.
 */
import type { ReactNode } from 'react';

export type ActionIconName =
  | 'plus' | 'check' | 'edit' | 'close' | 'trash' | 'eye' | 'filter' | 'download' | 'upload'
  | 'search' | 'send' | 'star' | 'refresh' | 'print' | 'copy' | 'calculator' | 'save'
  | 'lock' | 'thumbsUp' | 'book' | 'camera' | 'history' | 'receive' | 'clock';

const PATHS: Record<ActionIconName, ReactNode> = {
  plus: <path d="M12 5v14M5 12h14" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  save: <path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8 3v5h7V3M7 21v-7h10v7" />,
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3M12 15v2.5" />
    </>
  ),
  thumbsUp: (
    <>
      <path d="M7 10v11H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3Z" />
      <path d="M7 10l3.5-6.5a1.8 1.8 0 0 1 3 .8V9h5.2a2 2 0 0 1 2 2.3l-1.2 7.2a2 2 0 0 1-2 1.7H7" />
    </>
  ),
  book: <path d="M12 6.5C10 5 7 4.5 3 5v13c4-.5 7 0 9 1.5 2-1.5 5-2 9-1.5V5c-4-.5-7 0-9 1.5Zm0 0v13" />,
  edit: (
    <>
      <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" />
      <path d="M13.5 6.5l4 4" />
    </>
  ),
  camera: (
    <>
      <path d="M4 8h3l1.5-2.5h7L17 8h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" />
      <circle cx="12" cy="13.5" r="3.5" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6 6 18" />,
  trash: (
    <>
      <path d="M4 7h16M10 11v6M14 11v6" />
      <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7S2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  filter: <path d="M4 5h16l-6 7.5V19l-4 1.5v-8L4 5Z" />,
  download: <path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 20h14" />,
  upload: <path d="M12 20V9m-4.5 4.5L12 9l4.5 4.5M5 4h14" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M20 20l-4.2-4.2" />
    </>
  ),
  send: <path d="M4 12 20 4l-5 16-3.5-6.5L4 12Zm7.5 1.5L20 4" />,
  star: <path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9L12 3.5Z" />,
  refresh: <path d="M20 11a8 8 0 0 0-14.3-4.6L4 8m0-4v4h4M4 13a8 8 0 0 0 14.3 4.6L20 16m0 4v-4h-4" />,
  print: (
    <>
      <path d="M7 9V3h10v6M7 17H4v-6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v6h-3" />
      <path d="M7 14h10v7H7z" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
    </>
  ),
  // T-767 S5: a clock with an arrow winding back (history); a tray with an arrow dropping in (receive). The arrow is part of the SVG, not a text glyph in a label.
  history: <path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5M4 4v4.5h4.5M12 8v4l3 2" />,
  receive: <path d="M12 3v9m-3.5-3.5L12 12l3.5-3.5M4 14h4l1 2h6l1-2h4v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-5Z" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.5 2" />
    </>
  ),
  calculator: (
    <>
      <rect x="5" y="3" width="14" height="18" rx="2" />
      <path d="M8.5 7h7M8.5 11h.01M12 11h.01M15.5 11h.01M8.5 14.5h.01M12 14.5h.01M15.5 14.5h.01M8.5 18h.01M12 18h3.5" />
    </>
  ),
};

export function ActionIcon({ name, size = 16 }: { readonly name: ActionIconName; readonly size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

/** First match wins. Each pattern reads the START of the button's words ("Save draft", "+ Add supplier"). */
const RULES: ReadonlyArray<readonly [RegExp, ActionIconName]> = [
  [/^\+/, 'plus'],
  [/^(add|new|record|log|create|hire|open a|open new)\b/i, 'plus'],
  [/^(save|update)\b/i, 'save'],
  [/^keep\b/i, 'check'],
  [/^(edit|change|rename|correct)\b/i, 'edit'],
  [/^close\s+\S/i, 'lock'],
  [/^(cancel|dismiss|discard)\b|^close$/i, 'close'],
  [/^(delete|remove)\b/i, 'trash'],
  [/^(show|view|preview|open)\b/i, 'eye'],
  [/^filter\b|^apply( filters?)?$/i, 'filter'],
  [/^(download|export)\b/i, 'download'],
  [/^(upload|attach|import)\b/i, 'upload'],
  [/^(search|find|look up)\b/i, 'search'],
  [/^verify\b/i, 'check'],
  [/^approve\b/i, 'thumbsUp'],
  [/^post\b/i, 'book'],
  [/^confirm\b/i, 'check'],
  [/^(submit|send)\b/i, 'send'],
  [/^make default\b/i, 'star'],
  [/^(refresh|reload|recompute|rerun|re-run|retry)\b/i, 'refresh'],
  [/^print\b/i, 'print'],
  [/^(copy|duplicate)\b/i, 'copy'],
  [/^history\b/i, 'history'],
  [/^receive\b/i, 'receive'],
  [/^(compute|calculate|run)\b/i, 'calculator'],
];

/** The button's words with a leading "+ " dropped: what the hover tip and the accessible name say. */
export function actionName(text: string): string {
  return text.replace(/^\+\s*/, '').trim();
}

/**
 * T-690 R1: a word that discards or permanently cancels something. It never gets the plain close X (that reads as
 * "close this dialog"): the button keeps its words, in the danger style.
 */
const DESTRUCTIVE = /^(discard\b|cancel\s+\S)/i;
export function isDestructiveWords(text: string): boolean {
  return DESTRUCTIVE.test(text.trim());
}

/**
 * T-690 R1: only a short, fixed label may become a bare icon. 1-2 words and nothing variable (a quoted name, a
 * number, a bracket, a template) - anything longer or dynamic keeps its words next to the icon (a pill), because a
 * tablet has no hover to reveal what an unlabeled glyph does.
 */
export function iconOnlyAllowed(text: string): boolean {
  const name = actionName(text);
  if (/[“”"'`{}()[\]\d:<>]/.test(name)) return false;
  return name.split(/\s+/).filter(Boolean).length <= 2;
}

export function actionIconFor(text: string): ActionIconName | null {
  const t = text.trim();
  if (DESTRUCTIVE.test(t)) return null;
  for (const [re, name] of RULES) if (re.test(t)) return name;
  return null;
}
