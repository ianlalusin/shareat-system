'use server';

/**
 * T-694 - the setup screen's two presses: "Show the plan" (a dry run, writes nothing) and "Confirm and set up". Both read the same form and call the same domain function
 * (`setUpPartnerCompany`); only `dryRun` differs. The domain re-checks that the person is a super admin of this company; this action only reads the form.
 * Data typed here goes to the database and nowhere else: no file is written.
 */
import { setUpPartnerCompany, type PartnerSetupInput } from '@shareat/domain';
import { organizationsRepo } from '@shareat/db';
import { errorMessage } from '@/lib/constraint-messages';
import { requireActor } from '../../../lib/session';
import { withOrgPrincipal } from '../../expenses/lib';
import { parseStaffLines } from './staff-lines';

export interface SetupOutcome {
  readonly ok: boolean;
  /** Plain words when `ok` is false. */
  readonly error?: string;
  readonly intent?: 'plan' | 'confirm';
  readonly status?: 'dry-run' | 'created' | 'resumed' | 'already-set-up';
  readonly orgCode?: string;
  readonly steps?: readonly { key: string; label: string; state: 'done' | 'todo' | 'added' }[];
}

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

export async function setUpPartnerAction(fd: FormData): Promise<SetupOutcome> {
  const actor = await requireActor('/partners/setup');
  const intent = str(fd, 'intent') === 'confirm' ? 'confirm' : 'plan';
  const kind = str(fd, 'kind') === 'licensee' ? 'licensee' : 'franchise';
  const parsed = parseStaffLines(str(fd, 'staff'));
  if (parsed.problem) return { ok: false, error: parsed.problem, intent };

  try {
    const licensor = await withOrgPrincipal(actor.orgId, (tx) => organizationsRepo.getOrgById(tx, actor.orgId));
    if (!licensor) return { ok: false, error: 'Your company could not be found. Sign in again.', intent };
    const owner = { last: str(fd, 'ownerLast'), first: str(fd, 'ownerFirst'), middle: null, email: str(fd, 'ownerEmail') };
    const base = {
      byPersonId: actor.personId,
      licensorOrgCode: licensor.code,
      org: { code: str(fd, 'orgCode'), name: str(fd, 'orgName') },
      store: { code: str(fd, 'storeCode'), name: str(fd, 'storeName'), address: str(fd, 'storeAddress') || null },
      owner,
      staff: parsed.staff,
      salesVisibleFrom: str(fd, 'salesVisibleFrom'),
    };
    const input: PartnerSetupInput =
      kind === 'licensee'
        ? {
            kind,
            ...base,
            licensee: {
              customerName: str(fd, 'customerName') || str(fd, 'orgName'),
              ratePercent: str(fd, 'ratePercent'),
              rateFrom: str(fd, 'rateFrom'),
              billingDay: Number(str(fd, 'billingDay') || '5'),
            },
          }
        : {
            kind,
            ...base,
            franchise: {
              franchisorPerson: { last: str(fd, 'ourLast'), first: str(fd, 'ourFirst'), middle: null, email: str(fd, 'ourEmail') },
              commissary: {
                customerName: str(fd, 'customerName') || str(fd, 'orgName'),
                supplierName: str(fd, 'supplierName'),
                creditLimit: str(fd, 'creditLimit') || null,
                creditTermsDays: str(fd, 'creditTermsDays') === '' ? null : Number(str(fd, 'creditTermsDays')),
                priceListName: str(fd, 'priceListName'),
              },
            },
          };
    const result = await setUpPartnerCompany(input, { dryRun: intent !== 'confirm' });
    return { ok: true, intent, status: result.status, orgCode: result.orgCode, steps: result.steps };
  } catch (err) {
    return { ok: false, error: errorMessage(err), intent };
  }
}
