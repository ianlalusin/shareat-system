import { requirePageAccess } from '../../../lib/page-access';
import { listStores, loadClockModes, loadTrial, percent, weekLabel } from './lib';
import { setClockModeAction } from './actions';
import { Page } from '@/components/shell/Page';
import { Badge, ConfirmDestructive, FlashBanner, NumTd, Table, Td, Th } from '@/components/ui';
import { withFlash } from '@/lib/flash';

export const metadata = { title: 'Face clock-in — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  ok?: string;
  error?: string;
}

// busiest-first: "How each store clocks in" first (the switch is the one thing done here); the trial results are read-only and come second. (T-683)

/**
 * `/settings/face-clock`. T-659 S3. Spec: C:/shareat/659-spec.md S3.3 and S3.4.
 *
 * Two small things, both for the people who run the trial: switch a store between the scanner and the camera (with a confirm), and read how the camera trial is going
 * (counts per store per week: how many clocked in with the camera, how many matched, how many a manager had to check, how many were overrides, how long it took).
 * The trial report is counts only: no name, no photo, no score. A store on the camera still accepts the scanner, so the fingerprint reader keeps working during the trial.
 */
export default async function FaceClockSettingsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/settings/face-clock');
  if (refusal) return refusal;
  const stores = (await listStores(actor.orgId)).map((s) => ({ id: s.id, name: s.name }));
  const [modes, weeks] = await Promise.all([loadClockModes(actor, stores), loadTrial(actor, stores)]);

  return (
    <Page
      density="table"
      title="Face clock-in"
      description="Choose how each store clocks in, the scanner or the camera, and see how the camera trial is going. A store on the camera still accepts the scanner."
    >
      <FlashBanner flash={sp} />

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">How each store clocks in</h2>
        {modes.length === 0 ? (
          <p className="rounded-[20px] border border-dashed border-surface-border p-4 text-center text-sm text-muted">You do not manage the settings of any store.</p>
        ) : (
          <Table dense label="Clock mode by store" card={{ title: 'Store', subtitle: 'Clocks in with', keys: [] }}>
            <thead>
              <tr>
                <Th>Store</Th>
                <Th>Clocks in with</Th>
                <Th>Change</Th>
              </tr>
            </thead>
            <tbody>
              {modes.map((m) => (
                <tr key={m.storeId}>
                  <Td>{m.storeName}</Td>
                  <Td>
                    <Badge tone={m.mode === 'face' ? 'info' : 'closed'} label={m.mode === 'face' ? 'The camera' : 'The scanner'} />
                  </Td>
                  <Td>
                    <form action={setClockModeAction} className="flex flex-wrap items-center gap-2">
                      <input type="hidden" name="storeId" value={m.storeId} />
                      <input type="hidden" name="mode" value={m.mode === 'face' ? 'scanner' : 'face'} />
                      {m.mode === 'face' ? (
                        <ConfirmDestructive
                          tier="confirm"
                          quiet
                          label="Switch to the scanner"
                          consequence="The tablets go back to the badge and fingerprint box from the next shift day. Camera clock-ins already recorded stay, and stay open for review."
                        />
                      ) : (
                        <ConfirmDestructive
                          tier="confirm"
                          quiet
                          label="Switch to the camera"
                          consequence="From the next shift day the tablets show the passcode keypad and the camera. The scanner keeps working beside it. Enrol everyone first: a person with no enrolled face is sent to a manager to be clocked in."
                        />
                      )}
                    </form>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Camera trial, week by week</h2>
        <p className="text-sm text-muted">
          Counts only. The camera passes in week 2 when under 5% of clock-ins need a manager to check them, under 2% are manager overrides, and the median time from typing the passcode to the
          picture is under 6 seconds.
        </p>
        {weeks.length === 0 ? (
          <p className="rounded-[20px] border border-dashed border-surface-border p-4 text-center text-sm text-muted">No camera clock-ins yet.</p>
        ) : (
          <Table dense label="Camera trial by store and week" card={{ title: 'Store', subtitle: 'Week of', keys: ['Clock-ins', 'Matched', 'Checked', 'Overrides', 'Median'] }}>
            <thead>
              <tr>
                <Th>Store</Th>
                <Th>Week of</Th>
                <Th numeric>Clock-ins</Th>
                <Th numeric>Matched</Th>
                <Th numeric>Needed a check</Th>
                <Th numeric>Overrides</Th>
                <Th numeric>Median seconds</Th>
              </tr>
            </thead>
            <tbody>
              {weeks.map((w) => (
                <tr key={`${w.storeId}-${w.weekStart}`}>
                  <Td>{w.storeName}</Td>
                  <Td>{weekLabel(w.weekStart)}</Td>
                  <NumTd>{w.punches}</NumTd>
                  <NumTd>{percent(w.matched, w.punches)}</NumTd>
                  <NumTd>{percent(w.flagged, w.punches)}</NumTd>
                  <NumTd>{percent(w.overrides, w.punches)}</NumTd>
                  <NumTd>{w.medianSeconds === null ? '—' : w.medianSeconds}</NumTd>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>
    </Page>
  );
}
