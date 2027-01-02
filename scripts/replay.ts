/**
 * `npm run replay -- --org=<id> --as=<person id> --kinds=sales_day --from=2026-12-01 --to=2026-12-14 [--store=<id>] [--wipe]` - T-725 R0: replays what the OLD ERP (v1) holds into
 * this system, or wipes what a replay made.
 *
 * Read-only on v1 (`V1_ERP_FIRESTORE_KEY_PATH`, `.get()` only). Every record ends `landed` or `refused` with a plain reason; a second run copies nothing twice; a store is only replayed up to its
 * "Last day on v1". `--as` is the signed-in admin's person id: the run is gated on `run_legacy_replay` for that person and audited under them. Exit code is non-zero when any record stopped on an error.
 *
 * Not a scheduled job: Ian runs it, or presses the button on `/replay`.
 */
import { config } from 'dotenv';
import { closeDb } from '@shareat/db';
import { DEFAULT_REPLAY_KINDS, liveV1ErpDocLister, liveV1PhotoReader, livePorts, replayRun, wipeReplay } from '@shareat/domain';
import { scriptArg } from './lib/args';
import { systemUrlRefusal } from './lib/rehearsal/guards';

config({ path: '.env.local' });

async function main(): Promise<number> {
  const mismatch = systemUrlRefusal(process.env);
  if (mismatch) {
    console.error(`replay: REFUSED. ${mismatch}.`);
    return 2;
  }
  const orgId = scriptArg('org');
  const operatorId = scriptArg('as');
  const from = scriptArg('from');
  const to = scriptArg('to');
  const store = scriptArg('store');
  const kinds = (scriptArg('kinds') ?? DEFAULT_REPLAY_KINDS.join(',')).split(',').map((k) => k.trim()).filter((k) => k !== '');
  const wipe = process.argv.includes('--wipe');
  if (!orgId || !operatorId || !from || !to) {
    console.error('replay: --org=<id>, --as=<person id>, --from=YYYY-MM-DD and --to=YYYY-MM-DD are all required.');
    return 2;
  }
  const lister = liveV1ErpDocLister();
  if (!lister) {
    console.error('replay: V1_ERP_FIRESTORE_KEY_PATH is not set, so the old ERP cannot be read.');
    return 2;
  }
  const input = { orgId, operatorId, kinds, from, to, ...(store ? { storeIds: [store] } : {}) };
  const photos = await liveV1PhotoReader(); // CAPTURE_ERP_SA_KEY_FILE, local only; a 403 lands the invoice without a photo and says so
  const ports = livePorts({ lister, ctx: photos ? { photos } : {} });
  console.log(`replay: ${wipe ? 'WIPE' : 'replay'} ${kinds.join(',')} ${from}..${to}${store ? ` store ${store}` : ' (all stores)'}`);
  const r = wipe ? await wipeReplay(input, ports) : await replayRun(input, ports);
  const c = r.counts;
  console.log(
    `replay: run ${r.runId} ${r.status} - read ${c.seen}, landed ${c.landed}, refused ${c.refused}, already there ${c.alreadyLanded}, changed in v1 ${c.changedInV1}, wiped ${c.wiped}, errors ${c.errors}`,
  );
  for (const note of c.errorNotes) console.error(`replay:   ${note}`);
  return r.status === 'succeeded' ? 0 : 1;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error('replay failed:', err instanceof Error ? err.message : String(err));
    await closeDb();
    process.exit(1);
  });
