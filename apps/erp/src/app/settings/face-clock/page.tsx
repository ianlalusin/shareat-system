import { storeListScope } from '@/lib/store-scope';
import { listStores, loadClockModes, loadFaceNotice, loadTrial, percent, weekLabel } from './lib';
import { publishFaceNoticeAction, setClockModeAction } from './actions';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { Badge, ConfirmDestructive, Field, FlashBanner, NumTd, Table, Td, Textarea, Th, EmptyState, SignalTip } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { ATTENDANCE_FACE_NOTICE_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { withFlash } from '@/lib/flash';

export const metadata = { title: 'Face clock-in — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  ok?: string;
  error?: string;
  store?: string;
}

// busiest-first: "How each store clocks in" first (the switch is the one thing done here); the privacy notice (edited rarely, by an administrator) second; the trial results are read-only and come last. (T-683)

/**
 * `/settings/face-clock`. T-659 S3. Spec: C:/shareat/659-spec.md S3.3 and S3.4.
 *
 * Two small things, both for the people who run the trial: switch a store between the scanner and the camera (with a confirm), and read how the camera trial is going
 * (counts per store per week: how many clocked in with the camera, how many matched, how many a manager had to check, how many were overrides, how long it took).
 * The trial report is counts only: no name, no photo, no score. A store on the camera still accepts the scanner, so the fingerprint reader keeps working during the trial.
 *
 * T-659 S4: the PRIVACY NOTICE section. The text staff read before they agree to be enrolled, and its version number (each consent records the version). Publishing writes a new
 * version and never edits an old one; the form is drawn only for the administrator capability (the action's domain call enforces it again).
 */
export default async function FaceClockSettingsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  // T-771 S2: the clock-mode table follows the top bar (one store, or All stores). The privacy notice and the camera trial stay organisation-wide.
  const scope = await storeListScope('/settings/face-clock', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;
  const stores = (await listStores(actor.orgId)).map((s) => ({ id: s.id, name: s.name }));
  const shown = storeId ? stores.filter((s) => s.id === storeId) : stores;
  const [modes, weeks, { notice, canPublish }] = await Promise.all([loadClockModes(actor, shown), loadTrial(actor, stores), loadFaceNotice(actor)]);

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
                    {m.mode === null ? (
                      <Badge tone="closed" label="No attendance policy" />
                    ) : (
                      <Badge tone={m.mode === 'face' ? 'info' : 'closed'} label={m.mode === 'face' ? 'The camera' : 'The scanner'} />
                    )}
                  </Td>
                  <Td>
                    {m.mode === null ? (
                      <form action="/settings/attendance" method="get">
                        <input type="hidden" name="store" value={m.storeId} />
                        <SubmitButton variant="secondary" title="Set up this store's attendance policy first">Set up</SubmitButton>
                      </form>
                    ) : (
                    <form action={setClockModeAction} className="flex flex-wrap items-center gap-2">
                      <input type="hidden" name="storeId" value={m.storeId} />
                      <input type="hidden" name="mode" value={m.mode === 'face' ? 'scanner' : 'face'} />
                      {m.mode === 'face' ? (
                        <ConfirmDestructive
                          tier="confirm"
                          quiet
                          label="Use scanner"
                          consequence="The tablets go back to the badge and fingerprint box from the next shift day. Camera clock-ins already recorded stay, and stay open for review."
                        />
                      ) : (
                        <ConfirmDestructive
                          tier="confirm"
                          quiet
                          label="Use camera"
                          consequence="From the next shift day the tablets show the passcode keypad and the camera. The scanner keeps working beside it. Enrol everyone first: a person with no enrolled face is sent to a manager to be clocked in."
                        />
                      )}
                    </form>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="flex items-center text-lg font-semibold">Privacy notice
          <SignalTip kind="help" label="Privacy notice">
          Staff read this before they agree to have their face enrolled. Publishing a new version does not delete earlier ones. Each staff member agrees to the version they read. People already
          enrolled keep clocking in with the camera; anyone enrolled or re-enrolled after you publish reads the new version and agrees to it again with their own passcode.
        </SignalTip>
        </h2>
        {notice ? (
          <div className="space-y-2 rounded-[20px] border border-surface-border p-4">
            <p className="text-sm font-semibold">Current version: {notice.version}</p>
            <p className="whitespace-pre-wrap text-sm">{notice.body}</p>
          </div>
        ) : (
          <EmptyState size="sm" illustration="truck" title="No privacy notice has been published yet." body="Nobody can be enrolled until one is." />
        )}
        {canPublish ? (
          <CheckedForm rules={ATTENDANCE_FACE_NOTICE_RULES} action={publishFaceNoticeAction} className="space-y-4">
            <Field label="Notice text" rule={ATTENDANCE_FACE_NOTICE_RULES.body}>
              <Textarea {...nativeAttrs(ATTENDANCE_FACE_NOTICE_RULES.body)} id="face-notice-body" rows={10} defaultValue={notice?.body ?? ''} className="w-full" />
            </Field>
            <SubmitButton variant="primary">
              Publish notice
            </SubmitButton>
            <p className="text-xs text-muted">This becomes version {(notice?.version ?? 0) + 1}. Earlier versions are kept.</p>
          </CheckedForm>
        ) : (
          <p className="text-sm text-muted">Only an administrator can change the notice.</p>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="flex items-center text-lg font-semibold">Camera trial, week by week
          <SignalTip kind="help" label="Camera trial">
          Counts only. The camera passes in week 2 when under 5% of clock-ins need a manager to check them, under 2% are manager overrides, and the median time from typing the passcode to the
          picture is under 6 seconds.
        </SignalTip>
        </h2>
        {weeks.length === 0 ? (
          <EmptyState size="sm" illustration="truck" title="No camera clock-ins yet." />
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
