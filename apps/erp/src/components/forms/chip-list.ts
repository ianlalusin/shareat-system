/**
 * T-689 S1 - the pure half of `ChipListField`: a short list that belongs to a record (other names, tags) edited as chips.
 *
 * `keep` are the stored entries still wanted (each has an id); `added` are new texts, not saved yet. Removing a stored entry only
 * takes it off `keep` - nothing is deleted until the form is saved. `reset` goes back to what is STORED (Cancel), never to a
 * half-edited state.
 */
export interface Chip {
  id: string;
  text: string;
}

export interface ChipListState {
  keep: Chip[];
  added: string[];
}

export type ChipListEvent =
  | { type: 'remove'; id: string }
  | { type: 'removeAdded'; text: string }
  | { type: 'add'; text: string }
  | { type: 'reset'; stored: readonly Chip[] };

/** The text as the domain will read it: trimmed, inner whitespace collapsed to one space. */
export function chipText(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

/**
 * The state a list starts in. After a refused save, `restoredKeep` / `restoredAdd` (what was on the screen) win over the stored
 * list; a restored id that no longer exists is simply not shown.
 */
export function initialChipList(stored: readonly Chip[], restoredKeep?: readonly string[], restoredAdd?: readonly string[]): ChipListState {
  const keep = restoredKeep ? stored.filter((c) => restoredKeep.includes(c.id)) : [...stored];
  return { keep, added: restoredAdd ? restoredAdd.map(chipText).filter((t) => t !== '') : [] };
}

export function chipListReducer(state: ChipListState, event: ChipListEvent): ChipListState {
  switch (event.type) {
    case 'remove':
      return { ...state, keep: state.keep.filter((c) => c.id !== event.id) };
    case 'removeAdded':
      return { ...state, added: state.added.filter((t) => t !== event.text) };
    case 'add': {
      const text = chipText(event.text);
      if (text === '') return state;
      const lower = text.toLowerCase();
      if (state.keep.some((c) => c.text.toLowerCase() === lower) || state.added.some((t) => t.toLowerCase() === lower)) return state;
      return { ...state, added: [...state.added, text] };
    }
    case 'reset':
      return { keep: [...event.stored], added: [] };
  }
}
