/**
 * UIUX S3 - the Compact and Board renderers of one dashboard band, plus `One` (a tile's own `Render`, used by Classic and by the tiles that have no summary).
 * Pure presentation over the outcomes the page already loaded: nothing here loads anything.
 */
import type { ReactNode } from 'react';
import { LinkRow, NumTd, RowLink, Table, Td, Th } from '@/components/ui/Table';
import { BAND_TITLE, sectionHead, type AnyTile, type BandId, type Tile, type TileOutcome, type TileSummary } from '@/app/dashboard/tiles';
import { CouldNotLoad } from './TileCard';
import { StatCard } from './StatCard';
import { TONE_CLASS, TONE_WORD } from './dash-look';

/** A tile's own `Render`, or the small "Could not load" card when its loader threw. */
export function One({ o }: { o: TileOutcome }): ReactNode {
  const t = o.tile as AnyTile & { Render: (p: { data: unknown }) => ReactNode };
  if (o.failed) return <CouldNotLoad id={t.id} kicker={t.title} />;
  return <>{t.Render({ data: o.data })}</>;
}

/** Headings for the bands the original page left without one. */
const OWN_TITLE: Partial<Record<BandId, string>> = {
  sales: 'Sales', position: 'Financial position', ops: 'Channels and operations', wait: 'Waiting on you', govpay: 'Government payments', usage: 'Usage check',
};
const titleOf = (band: BandId) => BAND_TITLE[band] ?? OWN_TITLE[band] ?? '';

/**
 * Splits one band: every figure of every tile that has a `summary` (in list order; a failed one is a "Could not load" row), and the tiles that keep their `Render`.
 * A failed tile with no `summary` stays in `full` so `One` shows its card.
 */
function split(group: TileOutcome[]): { rows: TileSummary[]; full: TileOutcome[] } {
  const rows: TileSummary[] = [];
  const full: TileOutcome[] = [];
  for (const o of group) {
    const t = o.tile as unknown as Tile<unknown>;
    if (typeof t.summary !== 'function') full.push(o);
    else if (o.failed) rows.push({ label: t.title, value: 'Could not load', href: null });
    else rows.push(...t.summary(o.data));
  }
  return { rows, full };
}

function Note({ r }: { r: TileSummary }) {
  return (
    <>
      {r.tone ? <strong className={TONE_CLASS[r.tone]}>{TONE_WORD[r.tone]}</strong> : null}
      {r.tone && r.note ? ' · ' : null}
      {r.note}
    </>
  );
}

export function CompactBand({ band, group }: { band: BandId; group: TileOutcome[] }) {
  const { rows, full } = split(group);
  const title = titleOf(band);
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      <h2 className="m-0 border-t-2 border-ink pt-2 font-display text-xl font-bold leading-none">{title}</h2>
      {rows.length > 0 ? (
        <Table label={title} card={{ title: 'What', subtitle: 'Figure', keys: ['Note'] }}>
          <thead>
            <tr>
              <Th>What</Th>
              <Th numeric>Figure</Th>
              <Th>Note</Th>
              <Th>Open</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const cells = (
                <>
                  <Td>{r.label}</Td>
                  <NumTd>{r.value}</NumTd>
                  <Td className="text-muted"><Note r={r} /></Td>
                  <Td>{r.href ? <RowLink href={r.href} aria-label={`Open ${r.label}`}>Open</RowLink> : null}</Td>
                </>
              );
              return r.href ? <LinkRow key={`${r.label}-${i}`}>{cells}</LinkRow> : <tr key={`${r.label}-${i}`} className="h-11">{cells}</tr>;
            })}
          </tbody>
        </Table>
      ) : null}
      {full.length > 0 ? <div className="flex min-w-0 flex-col gap-4">{full.map((o) => <One key={o.tile.id} o={o} />)}</div> : null}
    </section>
  );
}

export function BoardBand({ band, group }: { band: BandId; group: TileOutcome[] }) {
  const { rows, full } = split(group);
  const title = titleOf(band);
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      {sectionHead(title, '')}
      {rows.length > 0 ? (
        <div className="grid gap-2 grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6">
          {rows.map((r, i) => (
            <StatCard key={`${r.label}-${i}`} label={r.label} value={r.value} note={r.note} href={r.href} tone={r.tone} currency={false} className="border" />
          ))}
        </div>
      ) : null}
      {full.length > 0 ? (
        <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
          {full.map((o) => <div key={o.tile.id} className="min-w-0 xl:col-span-2"><One o={o} /></div>)}
        </div>
      ) : null}
    </section>
  );
}
