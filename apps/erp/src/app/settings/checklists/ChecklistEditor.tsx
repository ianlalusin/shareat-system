'use client';

import { useState } from 'react';
import { Badge, Button, Dialog, EmptyNote, Input, LinkRow, NumTd, ROW_LINK_STRETCH, Select, Table, Td, Th } from '@/components/ui';
import { useDraft } from '../../checklists/use-draft';
import { useSend } from '../../checklists/use-send';
import { SHIFT_LABEL, type Shift } from '../../checklists/view';
import { saveChecklistAction } from './actions';

export interface EditableList {
  readonly id: string;
  readonly name: string;
  readonly shift: Shift;
  readonly positionId: string | null;
  readonly position: string;
  readonly isActive: boolean;
  /** Changes when the list is saved, so a kept draft of an older copy is not reopened. */
  readonly version: string;
  readonly items: ReadonlyArray<{ readonly id: string; readonly text: string; readonly needsPhoto: boolean }>;
}

interface Item {
  key: string;
  id?: string;
  text: string;
  needsPhoto: boolean;
}

interface Draft {
  name: string;
  shift: Shift;
  positionId: string;
  isActive: boolean;
  items: Item[];
}

const draftOf = (list: EditableList | null): Draft => ({
  name: list?.name ?? '',
  shift: list?.shift ?? 'opening',
  positionId: list?.positionId ?? '',
  isActive: list?.isActive ?? true,
  items: (list?.items ?? []).map((i) => ({ key: i.id, id: i.id, text: i.text, needsPhoto: i.needsPhoto })),
});

export function ChecklistEditor({
  storeId,
  personId,
  positions,
  lists,
}: {
  storeId: string;
  personId: string;
  positions: ReadonlyArray<{ id: string; name: string }>;
  lists: readonly EditableList[];
}) {
  const [editing, setEditing] = useState<EditableList | 'new' | null>(null);
  const list = editing === 'new' ? null : editing;

  return (
    <div className="space-y-4">
      <Button type="button" variant="primary" onClick={() => setEditing('new')}>
        + Checklist
      </Button>
      {lists.length === 0 ? (
        <EmptyNote>This store has no checklist yet.</EmptyNote>
      ) : (
        <Table label="Checklist lists">
          <thead>
            <tr>
              <Th>Checklist</Th>
              <Th>Shift</Th>
              <Th>Position</Th>
              <Th numeric>Items</Th>
              <Th>State</Th>
            </tr>
          </thead>
          <tbody>
            {lists.map((l) => (
              <LinkRow key={l.id}>
                <Td>
                  <button type="button" data-row-link="" aria-label={`Edit ${l.name}`} className={`min-h-11 text-left underline underline-offset-2 ${ROW_LINK_STRETCH}`} onClick={() => setEditing(l)}>
                    {l.name}
                  </button>
                </Td>
                <Td>{SHIFT_LABEL[l.shift]}</Td>
                <Td>{l.position}</Td>
                <NumTd>{l.items.length}</NumTd>
                <Td><Badge tone={l.isActive ? 'success' : 'closed'} label={l.isActive ? 'Active' : 'Retired'} /></Td>
              </LinkRow>
            ))}
          </tbody>
        </Table>
      )}
      {editing ? (
        <EditWindow
          key={list?.id ?? 'new'}
          draftKey={`checklist:edit:${personId}:${storeId}:${list ? `${list.id}:${list.version}` : 'new'}`}
          storeId={storeId}
          positions={positions}
          list={list}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

function EditWindow({
  draftKey,
  storeId,
  positions,
  list,
  onClose,
}: {
  draftKey: string;
  storeId: string;
  positions: ReadonlyArray<{ id: string; name: string }>;
  list: EditableList | null;
  onClose: () => void;
}) {
  const [initial] = useState(() => draftOf(list));
  const { value: draft, update, clear } = useDraft<Draft>(draftKey, initial);
  const { run, pending, error } = useSend();

  const setItem = (key: string, patch: Partial<Item>) => update((d) => ({ ...d, items: d.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) }));
  const move = (index: number, by: number) =>
    update((d) => {
      const items = [...d.items];
      const [item] = items.splice(index, 1);
      items.splice(index + by, 0, item!);
      return { ...d, items };
    });

  const save = () =>
    run(
      () =>
        saveChecklistAction({
          ...(list ? { id: list.id } : {}),
          storeId,
          shift: draft.shift,
          positionId: draft.positionId || null,
          name: draft.name,
          isActive: draft.isActive,
          items: draft.items.map((i, sortOrder) => ({ ...(i.id ? { id: i.id } : {}), text: i.text, needsPhoto: i.needsPhoto, sortOrder })),
        }),
      () => {
        clear();
        onClose();
      },
    );

  return (
    <Dialog
      open
      onClose={onClose}
      title={list ? 'Edit checklist' : 'New checklist'}
      size="lg"
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2 px-4 py-2">
          {error ? (
            <p role="alert" className="mr-auto text-sm text-danger">
              {error}
            </p>
          ) : null}
          <Button type="button" icon={null} onClick={() => { clear(); onClose(); }}>
            Cancel
          </Button>
          <Button type="button" variant="primary" disabled={pending} onClick={save}>
            Save
          </Button>
        </div>
      }
    >
      <div className="space-y-4 px-[var(--erp-dialog-pad)]">
        <label className="block text-sm">
          Name
          <Input name="name" value={draft.name} maxLength={120} className="mt-1 block w-full" onChange={(e) => update((d) => ({ ...d, name: e.target.value }))} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-sm">
            Shift
            <Select value={draft.shift} className="mt-1 block w-full" onChange={(e) => update((d) => ({ ...d, shift: e.target.value as Shift }))}>
              {Object.entries(SHIFT_LABEL).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </Select>
          </label>
          <label className="block text-sm">
            Position
            <Select value={draft.positionId} className="mt-1 block w-full" onChange={(e) => update((d) => ({ ...d, positionId: e.target.value }))}>
              <option value="">Anyone</option>
              {positions.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </label>
        </div>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4 accent-ink" checked={draft.isActive} onChange={(e) => update((d) => ({ ...d, isActive: e.target.checked }))} />
          Active
        </label>
        <ul className="space-y-2">
          {draft.items.map((item, index) => (
            <li key={item.key} className="flex flex-wrap items-center gap-2 border-t border-surface-border pt-2">
              <Input
                aria-label={`Item ${index + 1}`}
                value={item.text}
                maxLength={200}
                className="min-w-0 flex-[1_1_100%] sm:flex-1"
                onChange={(e) => setItem(item.key, { text: e.target.value })}
              />
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4 accent-ink" checked={item.needsPhoto} onChange={(e) => setItem(item.key, { needsPhoto: e.target.checked })} />
                Photo
              </label>
              <Button type="button" icon={null} aria-label={`Move item ${index + 1} up`} disabled={index === 0} onClick={() => move(index, -1)}>
                Up
              </Button>
              <Button type="button" icon={null} aria-label={`Move item ${index + 1} down`} disabled={index === draft.items.length - 1} onClick={() => move(index, 1)}>
                Down
              </Button>
              <Button type="button" icon={null} aria-label={`Retire item ${index + 1}`} onClick={() => update((d) => ({ ...d, items: d.items.filter((i) => i.key !== item.key) }))}>
                Retire
              </Button>
            </li>
          ))}
        </ul>
        <Button type="button" icon={null} onClick={() => update((d) => ({ ...d, items: [...d.items, { key: `new-${crypto.randomUUID()}`, text: '', needsPhoto: false }] }))}>
          Add item
        </Button>
      </div>
    </Dialog>
  );
}
