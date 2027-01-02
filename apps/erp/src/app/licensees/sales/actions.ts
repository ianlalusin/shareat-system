'use server';

/**
 * T-693 - the licensee sales button. A look is a press (POST), never a page load: one press writes one audit row on OUR log. Refusals (the database's own sentences, or authorize())
 * come back as words, not crashes.
 */
import { createElement, type ReactNode } from 'react';
import { parseTypedDate } from '@shareat/core/datetime';
import { pgErrorOf } from '@shareat/db/pg-error';
import { viewLicenseeSales } from '@shareat/domain';
import { errorMessage } from '@/lib/constraint-messages';
import { requireActor } from '../../../lib/session';
import { withActorPrincipal } from '../../expenses/lib';
import { LicenseeSalesRefused, LicenseeSalesResult } from './views';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** The licence functions' own sentences (migration 0316). Anything else with the same code is not shown raw. */
const OWN_SENTENCES: readonly RegExp[] = [
  /^Looking at a licensee needs a signed-in (organisation|person)\.$/,
  /^The signed-in person is not an active person of this organisation\.$/,
  /^This person does not hold the right to do this for a licensee\.$/,
  /^Your organisation has no licence agreement with that organisation\.$/,
  /^The licence agreement with that organisation ended on [\d-]+\.$/,
  /^Both a start date and an end date are needed\.$/,
  /^The end date [\d-]+ comes before the start date [\d-]+\.$/,
  /^Sales of this licensee are visible from [\d-]+; the range you asked for starts on [\d-]+\.$/,
  /^A range may cover at most 366 days; you asked for \d+ days\.$/,
];

function words(err: unknown): string {
  const pg = pgErrorOf(err);
  if (pg && (pg.code === '42501' || pg.code === '22023') && OWN_SENTENCES.some((r) => r.test(pg.message))) return pg.message;
  return errorMessage(err);
}

export async function viewLicenseeSalesAction(_prev: ReactNode | null, fd: FormData): Promise<ReactNode> {
  const actor = await requireActor('/licensees/sales');
  const licenseeOrgId = str(fd, 'licenseeOrgId');
  const from = parseTypedDate(str(fd, 'from'));
  const to = parseTypedDate(str(fd, 'to'));
  if (!UUID.test(licenseeOrgId)) return createElement(LicenseeSalesRefused, { words: 'Pick the licensee to look at.' });
  if (!from || !to) return createElement(LicenseeSalesRefused, { words: 'Enter both dates as mm/dd/yyyy, for example 01/02/2027.' });
  try {
    const lines = await withActorPrincipal(actor.orgId, actor.personId, (tx) => viewLicenseeSales(tx, actor, { licenseeOrgId, from, to }));
    return createElement(LicenseeSalesResult, { lines });
  } catch (err) {
    return createElement(LicenseeSalesRefused, { words: words(err) });
  }
}
