'use client';

/** T-674 S0: the live demo of each kit piece. Nothing here saves anywhere; the handlers only change what is on screen. */
import { useState } from 'react';
import { BulkBar, Combobox, DataTable, EditDialog, InlineCell, MenuRow, PageHeader, RowActions, RowHead, SIGNAL_KINDS, SIGNAL_NAMES, SignalCount, SignalIcon, SignalTip, StatusBadge, StorePicker, Switch, Tabs, Toolbar, cell } from '@/components/ui';

const STORES = ['Lipa', 'Batangas', 'Tanauan', 'Calamba', 'Santo Tomas'].map((name, i) => ({ id: `s${i + 1}`, name }));
const ROWS = [
  { id: 'a', group: 'Meats', name: 'Pork belly', price: '120.00', on: true },
  { id: 'b', group: 'Meats', name: 'Beef short rib', price: '180.00', on: false },
  { id: 'c', group: 'Sides', name: 'Garlic rice', price: '30.00', on: true },
];
const H2 = 'text-sm font-semibold uppercase tracking-wide text-muted';
const GRID = 'md:grid md:grid-cols-[1fr_9rem_8rem_6rem_auto_5rem_2.75rem] md:items-center md:gap-4';
const ROW_BTN = 'inline-flex min-h-11 items-center rounded-full border border-surface-border px-4 text-sm font-semibold hover:bg-canvas';
const EDIT_BTN = 'inline-flex min-h-11 items-center rounded-full border border-surface-border px-4 text-sm font-semibold hover:bg-canvas md:order-5';

export function KitDemo() {
  const [on, setOn] = useState(true);
  const [price, setPrice] = useState('120.00');
  const [editOpen, setEditOpen] = useState(false);
  const [ticked, setTicked] = useState(2);
  const [picked, setPicked] = useState('');
  return (
    <>
      <PageHeader wrapActions title="UI kit" description="Every piece of the one-look kit. Development only." actions={<a href="/menu" className="inline-flex min-h-11 items-center text-sm font-semibold underline">Open the menu</a>} />

      <section className="space-y-2">
        <h2 className={H2}>Signal icons: 8 kinds at 16, 20 and 24; one tip each; a count chip</h2>
        <ul className="divide-y divide-surface-border rounded-[20px] border border-surface-border bg-surface px-4">
          {SIGNAL_KINDS.map((k) => (
            <li key={k} className="flex min-h-11 items-center gap-4 text-sm">
              <span className="w-24 font-semibold">{SIGNAL_NAMES[k]}</span>
              <SignalIcon kind={k} size={16} label={SIGNAL_NAMES[k]} />
              <SignalIcon kind={k} size={20} label={SIGNAL_NAMES[k]} />
              <SignalIcon kind={k} size={24} label={SIGNAL_NAMES[k]} />
              <span className="text-muted">
                Tip for {SIGNAL_NAMES[k].toLowerCase()}
                <SignalTip kind={k} label="kit demo">This is the {SIGNAL_NAMES[k].toLowerCase()} tip. Hover, focus or tap to read it; Esc closes it.</SignalTip>
              </span>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-4">
          <SignalCount kind="warning" count={2} what="requests out over 7 days">
            <p className="text-sm">The two requests would show here.</p>
          </SignalCount>
          <SignalCount kind="error" count={1} what="refused save" />
        </div>
      </section>

      <section className="space-y-2">
        <h2 className={H2}>Store picker: 3 stores, then 5 stores</h2>
        <StorePicker stores={STORES.slice(0, 3)} currentId="s2" basePath="/dev/kit" />
        <StorePicker stores={STORES} currentId="s2" basePath="/dev/kit" />
      </section>

      <section className="space-y-2">
        <h2 className={H2}>Combobox: type to find, with a first group on top</h2>
        <label htmlFor="kit-combobox" className="text-sm font-medium">Item</label>
        <Combobox
          id="kit-combobox"
          name="kitItem"
          value={picked}
          onChange={setPicked}
          placeholder="Type to find"
          groups={[
            { label: 'Usual from Sample Foods', options: ROWS.slice(0, 1).map((r) => ({ id: r.id, label: r.name })) },
            { label: 'All items', options: ROWS.slice(1).map((r) => ({ id: r.id, label: r.name })) },
          ]}
        />
      </section>

      <section className="space-y-2">
        <h2 className={H2}>Tabs</h2>
        <Tabs basePath="/dev/kit" current="packages" label="Kit sections" items={[{ key: 'packages', label: 'Packages', count: 12, attention: 3 }, { key: 'refills', label: 'Refills', count: 4 }, { key: 'hours', label: 'Hours', count: null }]} />
      </section>

      <section className="space-y-2">
        <h2 className={H2}>Toolbar</h2>
        <Toolbar hidden={{}} q="" noun="packages" show="all" chips={[{ key: 'all', label: 'All', href: '/dev/kit' }, { key: 'on', label: 'On now', href: '/dev/kit?show=on' }, { key: 'needs', label: 'Needs setup', href: '/dev/kit?show=needs' }]} addHref="/dev/kit" addLabel="Add package" />
      </section>

      <section className="space-y-2">
        <h2 className={H2}>Row: name, status, then three controls (inline price, switch, Edit) and the ⋯ list</h2>
        <ul className="divide-y divide-surface-border rounded-[20px] border border-surface-border bg-surface px-4">
          <MenuRow grid={GRID}>
            <RowHead>
              <span className={`font-semibold ${cell(1)}`}>Pork belly</span>
              <span className={cell(2)}>
                <StatusBadge status="ready" />
              </span>
            </RowHead>
            <RowActions
              controls={[
                {
                  key: 'price',
                  node: (
                    <span className={cell(3)}>
                      <InlineCell numeric value={price} label="Price of Pork belly" onSave={(v) => (/^(?!0+(\.0+)?$)\d+(\.\d{1,2})?$/.test(v) ? (setPrice(Number(v).toFixed(2)), null) : 'Type a price above zero, like 120.00.')} />
                    </span>
                  ),
                },
                {
                  key: 'on',
                  node: (
                    <span className={cell(4)}>
                      <Switch on={on} label="Pork belly at this store" onToggle={() => setOn(!on)} />
                    </span>
                  ),
                },
                {
                  key: 'edit',
                  node: (
                    <button type="button" className={EDIT_BTN} onClick={() => setEditOpen(true)}>
                      Edit
                    </button>
                  ),
                },
              ]}
              moreOrder={7}
              more={{
                name: 'Pork belly',
                items: [
                  { key: 'kitchen', label: 'Kitchen', value: 'Grill', node: <span /> },
                  {
                    key: 'copy',
                    node: (
                      <button type="button" className="inline-flex min-h-11 w-full items-center rounded-[8px] px-2 text-left text-sm hover:bg-canvas">
                        Copy price to other stores
                      </button>
                    ),
                  },
                ],
              }}
            >
              <span className={`text-sm text-muted max-md:hidden ${cell(6)}`}>Grill</span>
            </RowActions>
          </MenuRow>
          <MenuRow grid={GRID} muted>
            <RowHead>
              <span className={`font-semibold ${cell(1)}`}>Beef short rib</span>
              <span className={cell(2)}>
                <StatusBadge lines={[{ words: 'No price at this store.', fixHref: '/dev/kit' }, { words: 'No kitchen station.', fixHref: '/dev/kit' }]} />
              </span>
            </RowHead>
          </MenuRow>
          <MenuRow grid={GRID} muted>
            <RowHead>
              <span className={`font-semibold ${cell(1)}`}>Garlic rice</span>
              <span className={cell(2)}>
                <StatusBadge status="off" />
              </span>
            </RowHead>
          </MenuRow>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className={H2}>Data table: groups, numbers on the right, stacked on a phone</h2>
        <DataTable
          label="Kit items"
          rows={ROWS}
          rowKey={(r) => r.id}
          groupBy={(r) => r.group}
          emptyWords="No items yet."
          columns={[
            { key: 'n', header: 'Name', cell: (r) => r.name },
            { key: 'p', header: 'Price', numeric: true, cell: (r) => r.price },
            { key: 's', header: 'Status', phoneRight: true, cell: (r) => <StatusBadge status={r.on ? 'ready' : 'off'} /> },
          ]}
        />
        <DataTable label="Empty" rows={[]} rowKey={(r: { id: string }) => r.id} emptyWords="No packages yet. Add one to start selling." columns={[]} />
        <DataTable label="Loading" state="loading" rows={[]} rowKey={(r: { id: string }) => r.id} emptyWords="" columns={[]} />
        <DataTable label="Error" state="error" rows={[]} rowKey={(r: { id: string }) => r.id} emptyWords="" columns={[]} />
      </section>

      <section className="space-y-2">
        <h2 className={H2}>Bulk bar (shows while rows are ticked)</h2>
        <button type="button" className={ROW_BTN} onClick={() => setTicked(ticked === 0 ? 2 : 0)}>
          {ticked === 0 ? 'Tick 2 rows' : 'Untick'}
        </button>
        <BulkBar count={ticked} noun="item" actionLabel="Switch on" preview="Switch both on at Lipa. Prices stay as they are." onApply={() => setTicked(0)} onClear={() => setTicked(0)} />
      </section>

      <EditDialog open={editOpen} onClose={() => setEditOpen(false)} title="Edit Pork belly" attention={['No kitchen station yet.']} onSave={() => setEditOpen(false)}>
        <label className="block text-sm">
          <span className="text-muted">Name</span>
          <input defaultValue="Pork belly" className="mt-1 min-h-11 w-full rounded-[12px] border border-field-border bg-field px-4" />
        </label>
      </EditDialog>
    </>
  );
}
