/**
 * Managing the statutory tables - T-190. `docs/tasks/190-payroll-statutory.md` ("Rates", "Lookups, refusals, immutability").
 *
 * Everything here needs `manage_payroll_rates` (org scope, admin only: "the accountant" is whoever Ian gives it to) and writes an
 * `audit_log` row in the same transaction. Rows are IMMUTABLE once confirmed (migration 0206): there is no edit. A correction is a new
 * row with a later `effective_from`; only a row that was never confirmed and never used can be deleted.
 */
import { auditLogRepo, employmentRepo, statutoryPaymentsRepo, statutoryRepo, type Tx } from '@shareat/db';
import { authorize, type Actor } from '@shareat/auth';
import { parseDecimalInput } from '../shared/money-input';
import { gone, refuse } from '../shared/refusal';
import { assertFieldRules } from '../shared/field-rules-assert';
import { normaliseEmployerNo } from './employer-no';
import { STAFF_GOV_ID_RULES } from '../field-rules/staff';
import { PAYROLL_BRACKET_SET_RULES, PAYROLL_MIN_WAGE_RULES, PAYROLL_STATUTORY_RATE_RULES } from '../field-rules/payroll';

const CAPABILITY = 'manage_payroll_rates' as const;
const AGENCIES = ['sss', 'philhealth', 'pagibig'] as const;
const FREQUENCIES = ['monthly', 'semi_monthly', 'weekly'] as const;
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

function assertDate(fn: string, v: string, what: string): void {
  if (!DATE_SHAPE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw refuse(`${fn}: ${what} "${v}" is not a date.`, `${what} must be a date, like 2026-07-01.`);
  }
}

/** T-190 audit gap 2: a table may not be dated into a period that is already paid (a posted payslip used the table then in force). */
async function assertNotPaidAlready(trx: Tx, orgId: string, fn: string, effectiveFrom: string): Promise<void> {
  const latest = await statutoryRepo.latestPostedPeriodEnd(trx, orgId);
  if (latest !== null && effectiveFrom <= latest) {
    throw refuse(
      `${fn}: effective_from ${effectiveFrom} is on or before the latest posted period_end ${latest}`,
      `A payroll period up to ${latest} is already paid, so a table cannot start on or before that date. Pick a date after ${latest}.`,
    );
  }
}

function run<T>(tx: Tx, fn: (trx: Tx) => Promise<T>): Promise<T> {
  return fn(tx);
}

export interface AddStatutoryRateInput {
  agency: (typeof AGENCIES)[number];
  /** Must be the 1st of a month: a contribution table takes effect only at a month's start. */
  effectiveFrom: string;
  eeRate: string;
  erRate: string;
  baseKind: 'gross' | 'basic';
  floor?: string | null;
  ceiling?: string | null;
  step?: string | null;
  lowThreshold?: string | null;
  lowEeRate?: string | null;
  ecThreshold?: string | null;
  ecLow?: string | null;
  ecHigh?: string | null;
  sourceRef: string;
}

/** Adds an UNCONFIRMED contribution row. It is not used by a POST until `confirmStatutoryRate`. */
export function addStatutoryRate(tx: Tx, actor: Actor, input: AddStatutoryRateInput): Promise<{ id: string }> {
  return run(tx, async (trx) => {
    await authorize(trx, actor, CAPABILITY);
    // T-440 S9 (ii): the screen's own rules, only once the gate has passed.
    assertFieldRules(PAYROLL_STATUTORY_RATE_RULES, { ...input });
    if (!AGENCIES.includes(input.agency)) {
      throw refuse(`addStatutoryRate: unknown agency ${input.agency}`, 'The agency must be SSS, PhilHealth or Pag-IBIG.');
    }
    assertDate('addStatutoryRate', input.effectiveFrom, 'The effective date');
    if (!input.effectiveFrom.endsWith('-01')) {
      throw refuse(
        `addStatutoryRate: effective_from ${input.effectiveFrom} is not the 1st of a month`,
        'A contribution table takes effect on the 1st of a month. Pick the first day of the month.',
      );
    }
    await assertNotPaidAlready(trx, actor.orgId, 'addStatutoryRate', input.effectiveFrom);
    if (!input.sourceRef.trim()) {
      throw refuse('addStatutoryRate: source_ref is blank', 'Say where this rate comes from (the circular or law), so it can be checked.');
    }
    const money = (v: string | null | undefined, label: string) =>
      parseDecimalInput(v, '14,2', `addStatutoryRate: ${label}`, label, { blank: 'null' });
    const rate = (v: string | null | undefined, label: string) =>
      parseDecimalInput(v, '14,4', `addStatutoryRate: ${label}`, label, { blank: 'null' });
    const row = await statutoryRepo.insertRate(trx, {
      orgId: actor.orgId,
      agency: input.agency,
      effectiveFrom: input.effectiveFrom,
      baseKind: input.baseKind,
      sourceRef: input.sourceRef.trim(),
      eeRate: parseDecimalInput(input.eeRate, '14,4', 'addStatutoryRate: the employee rate', 'The employee rate'),
      erRate: parseDecimalInput(input.erRate, '14,4', 'addStatutoryRate: the employer rate', 'The employer rate'),
      floor: money(input.floor, 'The floor'),
      ceiling: money(input.ceiling, 'The ceiling'),
      step: money(input.step, 'The step'),
      lowThreshold: money(input.lowThreshold, 'The low-band threshold'),
      lowEeRate: rate(input.lowEeRate, 'The low-band employee rate'),
      ecThreshold: money(input.ecThreshold, 'The EC threshold'),
      ecLow: money(input.ecLow, 'The lower EC amount'),
      ecHigh: money(input.ecHigh, 'The higher EC amount'),
    });
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'payroll_rate.change',
      storeId: null,
      entityId: row.id,
      before: null,
      after: { table: 'statutory_rates', event: 'add', agency: input.agency, effectiveFrom: input.effectiveFrom, eeRate: input.eeRate, erRate: input.erRate, baseKind: input.baseKind, sourceRef: input.sourceRef },
      source: 'web',
    });
    return row;
  });
}

/** The first confirmation of a row. A second one is refused (by the database too). */
export function confirmStatutoryRate(tx: Tx, actor: Actor, input: { id: string }): Promise<void> {
  return run(tx, async (trx) => {
    await authorize(trx, actor, CAPABILITY);
    const row = await statutoryRepo.getRate(trx, actor.orgId, input.id);
    if (!row) throw gone('confirmStatutoryRate: no such rate row', 'That rate row');
    if (row.confirmedAt) {
      throw refuse('confirmStatutoryRate: already confirmed', 'That rate is already confirmed. A confirmed rate cannot be changed; add a new row with a later date.');
    }
    if (!(await statutoryRepo.confirmRate(trx, actor.orgId, input.id, actor.personId))) {
      throw refuse('confirmStatutoryRate: lost the race', 'Someone else confirmed that rate first.');
    }
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'payroll_rate.change',
      storeId: null,
      entityId: input.id,
      before: { confirmed: false },
      after: { table: 'statutory_rates', event: 'confirm', agency: row.agency, effectiveFrom: row.effectiveFrom },
      source: 'web',
    });
  });
}

/** Discards (removes) a row that was never confirmed. A confirmed row, or one a payslip used, cannot be discarded. */
export function discardStatutoryRate(tx: Tx, actor: Actor, input: { id: string }): Promise<void> {
  return run(tx, async (trx) => {
    await authorize(trx, actor, CAPABILITY);
    const row = await statutoryRepo.getRate(trx, actor.orgId, input.id);
    if (!row) throw gone('discardStatutoryRate: no such rate row', 'That rate row');
    if (row.confirmedAt) {
      throw refuse('discardStatutoryRate: row is confirmed', 'A confirmed rate cannot be discarded. Add a new row with a later date instead.');
    }
    if (!(await statutoryRepo.deleteUnconfirmedRate(trx, actor.orgId, input.id))) {
      throw refuse('discardStatutoryRate: row not deletable', 'That rate cannot be discarded.');
    }
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'payroll_rate.change',
      storeId: null,
      entityId: input.id,
      before: { agency: row.agency, effectiveFrom: row.effectiveFrom },
      after: { table: 'statutory_rates', event: 'discard' },
      source: 'web',
    });
  });
}

/**
 * Adds an UNCONFIRMED withholding bracket set (every row shares one `effectiveFrom` and one frequency).
 * Returns the ids in the order given.
 */
export function addWithholdingBracketSet(
  tx: Tx,
  actor: Actor,
  input: {
    frequency: (typeof FREQUENCIES)[number];
    effectiveFrom: string;
    rows: { over: string; baseTax: string; rate: string }[];
    sourceRef: string;
  },
): Promise<{ ids: string[] }> {
  return run(tx, async (trx) => {
    await authorize(trx, actor, CAPABILITY);
    // T-440 S9 (ii): the screen's own rules, only once the gate has passed.
    assertFieldRules(PAYROLL_BRACKET_SET_RULES, {
      effectiveFrom: input.effectiveFrom,
      rows: input.rows.map((r) => [r.over, r.baseTax, r.rate].join(',')).join(String.fromCharCode(10)),
      sourceRef: input.sourceRef,
    });
    if (!FREQUENCIES.includes(input.frequency)) {
      throw refuse(`addWithholdingBracketSet: unknown frequency ${input.frequency}`, 'The pay frequency must be monthly, semi-monthly or weekly.');
    }
    assertDate('addWithholdingBracketSet', input.effectiveFrom, 'The effective date');
    if (input.rows.length === 0 || !input.sourceRef.trim()) {
      throw refuse('addWithholdingBracketSet: no rows or no source', 'Give the bracket rows and say where the table comes from.');
    }
    await assertNotPaidAlready(trx, actor.orgId, 'addWithholdingBracketSet', input.effectiveFrom);
    if (await statutoryRepo.bracketSetIsConfirmed(trx, actor.orgId, input.frequency, input.effectiveFrom)) {
      throw refuse(
        `addWithholdingBracketSet: the ${input.frequency} set from ${input.effectiveFrom} is confirmed and closed`,
        'That withholding table is already approved and closed. To change it, add a whole new table with a later date.',
      );
    }
    const parsed = input.rows.map((r) => ({
      over: parseDecimalInput(r.over, '14,2', 'addWithholdingBracketSet: over', 'The "over" amount'),
      baseTax: parseDecimalInput(r.baseTax, '14,2', 'addWithholdingBracketSet: base tax', 'The base tax'),
      rate: parseDecimalInput(r.rate, '14,4', 'addWithholdingBracketSet: rate', 'The rate'),
    }));
    const ids = await statutoryRepo.insertBrackets(trx, actor.orgId, input.frequency, input.effectiveFrom, parsed, input.sourceRef.trim());
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'payroll_rate.change',
      storeId: null,
      entityId: ids[0]!,
      before: null,
      after: { table: 'withholding_brackets', event: 'add', frequency: input.frequency, effectiveFrom: input.effectiveFrom, rows: input.rows.length, sourceRef: input.sourceRef },
      source: 'web',
    });
    return { ids };
  });
}

/** Confirms every row of a bracket set at once. */
export function confirmWithholdingBracketSet(
  tx: Tx,
  actor: Actor,
  input: { frequency: (typeof FREQUENCIES)[number]; effectiveFrom: string },
): Promise<{ confirmed: number }> {
  return run(tx, async (trx) => {
    await authorize(trx, actor, CAPABILITY);
    const ids = await statutoryRepo.confirmBrackets(trx, actor.orgId, input.frequency, input.effectiveFrom, actor.personId);
    if (ids.length === 0) {
      throw refuse('confirmWithholdingBracketSet: nothing to confirm', 'There is no unconfirmed table for that frequency and date.');
    }
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'payroll_rate.change',
      storeId: null,
      entityId: ids[0]!,
      before: { confirmed: false },
      after: { table: 'withholding_brackets', event: 'confirm', frequency: input.frequency, effectiveFrom: input.effectiveFrom, rows: ids.length },
      source: 'web',
    });
    return { confirmed: ids.length };
  });
}

/** Adds an UNCONFIRMED minimum-wage row for a store. */
export function addMinimumWage(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; effectiveFrom: string; dailyRate: string; wageOrderRef: string },
): Promise<{ id: string }> {
  return run(tx, async (trx) => {
    await authorize(trx, actor, CAPABILITY);
    // T-440 S9 (ii): the screen's own rules, only once the gate has passed.
    assertFieldRules(PAYROLL_MIN_WAGE_RULES, { ...input });
    assertDate('addMinimumWage', input.effectiveFrom, 'The effective date');
    await assertNotPaidAlready(trx, actor.orgId, 'addMinimumWage', input.effectiveFrom);
    if (!input.wageOrderRef.trim()) {
      throw refuse('addMinimumWage: wage order is blank', 'Say which wage order sets this rate, so it can be checked.');
    }
    const row = await statutoryRepo.insertMinimumWage(trx, {
      orgId: actor.orgId,
      storeId: input.storeId,
      effectiveFrom: input.effectiveFrom,
      dailyRate: parseDecimalInput(input.dailyRate, '14,2', 'addMinimumWage: the daily rate', 'The minimum daily wage'),
      wageOrderRef: input.wageOrderRef.trim(),
    });
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'payroll_rate.change',
      storeId: null,
      entityId: row.id,
      before: null,
      after: { table: 'minimum_wages', event: 'add', store: input.storeId, effectiveFrom: input.effectiveFrom, dailyRate: input.dailyRate, wageOrderRef: input.wageOrderRef },
      source: 'web',
    });
    return row;
  });
}

export function confirmMinimumWage(tx: Tx, actor: Actor, input: { id: string }): Promise<void> {
  return run(tx, async (trx) => {
    await authorize(trx, actor, CAPABILITY);
    if (!(await statutoryRepo.confirmMinimumWage(trx, actor.orgId, input.id, actor.personId))) {
      throw refuse('confirmMinimumWage: nothing to confirm', 'That minimum wage does not exist or is already confirmed.');
    }
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'payroll_rate.change',
      storeId: null,
      entityId: input.id,
      before: { confirmed: false },
      after: { table: 'minimum_wages', event: 'confirm', confirmed: true },
      source: 'web',
    });
  });
}

/** Discards a withholding table (every row of one frequency + date) that was never approved. */
export function discardWithholdingBracketSet(
  tx: Tx,
  actor: Actor,
  input: { frequency: (typeof FREQUENCIES)[number]; effectiveFrom: string },
): Promise<{ discarded: number }> {
  return run(tx, async (trx) => {
    await authorize(trx, actor, CAPABILITY);
    const ids = await statutoryRepo.discardUnconfirmedBracketSet(trx, actor.orgId, input.frequency, input.effectiveFrom);
    if (ids.length === 0) {
      throw refuse(
        'discardWithholdingBracketSet: nothing to discard (absent, or confirmed)',
        'That withholding table does not exist or is already approved. An approved table cannot be discarded; add a new one with a later date.',
      );
    }
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'payroll_rate.change',
      storeId: null,
      entityId: ids[0]!,
      before: { frequency: input.frequency, effectiveFrom: input.effectiveFrom, rows: ids.length },
      after: { table: 'withholding_brackets', event: 'discard' },
      source: 'web',
    });
    return { discarded: ids.length };
  });
}

/** Discards a minimum-wage row that was never approved. */
export function discardMinimumWage(tx: Tx, actor: Actor, input: { id: string }): Promise<void> {
  return run(tx, async (trx) => {
    await authorize(trx, actor, CAPABILITY);
    if (!(await statutoryRepo.minimumWageExists(trx, actor.orgId, input.id))) throw gone('discardMinimumWage: no such row', 'That minimum wage');
    if (!(await statutoryRepo.discardUnconfirmedMinimumWage(trx, actor.orgId, input.id))) {
      throw refuse('discardMinimumWage: row is confirmed', 'An approved minimum wage cannot be discarded. Add a new row with a later date.');
    }
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'payroll_rate.change',
      storeId: null,
      entityId: input.id,
      before: { table: 'minimum_wages' },
      after: { table: 'minimum_wages', event: 'discard' },
      source: 'web',
    });
  });
}

/**
 * T-754 (S-18): the grant is for THIS store, so the person must have an employment here in the actor's org. Same shape as `setPayRate`'s check
 * (an employment of this org at this store, ended ones included: that check asks where the employment is, not whether it is open).
 */
async function assertEmployedAtStore(trx: Tx, actor: Actor, personId: string, storeId: string): Promise<void> {
  if (!(await employmentRepo.personEmployedAtStore(trx, actor.orgId, personId, storeId))) {
    throw refuse('setGovernmentIds/setStatutoryDeductions: that person has no employment at this store.', 'That person does not work at this store.');
  }
}

/**
 * Sets a person's government numbers (blank clears one). `enrol_staff` at the person's store, as the staff page: the numbers are
 * personal data and also decide which agencies a payslip deducts. A wrong format is refused with a plain sentence.
 */
export function setGovernmentIds(
  tx: Tx,
  actor: Actor,
  input: { personId: string; storeId: string; sssNo?: string | null; philhealthNo?: string | null; pagibigNo?: string | null; tin?: string | null },
): Promise<void> {
  return run(tx, async (trx) => {
    await authorize(trx, actor, 'enrol_staff', { storeId: input.storeId });
    await assertEmployedAtStore(trx, actor, input.personId, input.storeId);
    // T-440: the shapes, the sentences and the stripping (dashes/spaces) live in ONE rule set shared with the screen; the
    // refusal's raw diagnostic names the field and never the number (government numbers are personal data).
    const ids = assertFieldRules(STAFF_GOV_ID_RULES, input) as Record<'sssNo' | 'philhealthNo' | 'pagibigNo' | 'tin', string | null>;
    // Numbers decide which agencies a payslip deducts: lock the person like a post does, so a run cannot read half a change.
    await statutoryRepo.lockPersons(trx, actor.orgId, [input.personId]);
    const [current] = await statutoryRepo.governmentIdsFor(trx, actor.orgId, [input.personId]);
    if (!(await statutoryRepo.setGovernmentIds(trx, actor.orgId, input.personId, ids))) {
      throw gone('setGovernmentIds: no such person', 'That person');
    }
    // Audit the FIELD NAMES that changed, never a number (government numbers are personal data).
    const pairs: [string, string | null, string | null][] = [
      ['sss_no', current?.sssNo ?? null, ids.sssNo],
      ['philhealth_no', current?.philhealthNo ?? null, ids.philhealthNo],
      ['pagibig_no', current?.pagibigNo ?? null, ids.pagibigNo],
      ['tin', current?.tin ?? null, ids.tin],
    ];
    const changed = pairs.filter(([, a, b]) => a !== b).map(([name]) => name);
    if (changed.length > 0) {
      await auditLogRepo.append(trx, actor.orgId, {
        actorPersonId: actor.personId,
        action: 'staff_gov_ids.changed',
        storeId: input.storeId,
        entityId: input.personId,
        before: { changedFields: changed },
        after: { changedFields: changed },
        source: 'web',
      });
    }
  });
}

/**
 * T-636 (migration 0288): tick each government contribution on or off for one person. Ian, 25 Nov 2026: for staff who are not covered, such as on-call staff,
 * after checking with the accountant (PH rules generally make these compulsory for employees; the app records the choice and who made it, it does not judge it).
 * Same capability as the numbers (`enrol_staff` at the person's store), authorized FIRST. One audit row (`person.statutory_deduction_set`) carrying the before
 * and after of each CHANGED tick; no change writes nothing. A posted payslip keeps its stored amounts; the next pay run reads the new ticks.
 */
export function setStatutoryDeductions(
  tx: Tx,
  actor: Actor,
  input: { personId: string; storeId: string; deductSss: boolean; deductPhilhealth: boolean; deductPagibig: boolean },
): Promise<{ changed: string[] }> {
  return run(tx, async (trx) => {
    await authorize(trx, actor, 'enrol_staff', { storeId: input.storeId });
    await assertEmployedAtStore(trx, actor, input.personId, input.storeId);
    const next = { deductSss: input.deductSss === true, deductPhilhealth: input.deductPhilhealth === true, deductPagibig: input.deductPagibig === true };
    // The ticks decide which agencies a payslip deducts: lock the person like a post does, so a run cannot read half a change.
    await statutoryRepo.lockPersons(trx, actor.orgId, [input.personId]);
    const [current] = await statutoryRepo.governmentIdsFor(trx, actor.orgId, [input.personId]);
    if (!current) throw gone('setStatutoryDeductions: no such person', 'That person');
    const keys = ['deductSss', 'deductPhilhealth', 'deductPagibig'] as const;
    const changed = keys.filter((k) => current[k] !== next[k]);
    if (changed.length === 0) return { changed: [] };
    await statutoryRepo.setStatutoryDeductions(trx, actor.orgId, input.personId, next);
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'person.statutory_deduction_set',
      storeId: input.storeId,
      entityId: input.personId,
      before: Object.fromEntries(changed.map((k) => [k, current[k]])),
      after: Object.fromEntries(changed.map((k) => [k, next[k]])),
      source: 'web',
    });
    return { changed: [...changed] };
  });
}

const EMPLOYER_AGENCIES = ['sss', 'philhealth', 'pagibig', 'bir'] as const;
type EmployerAgency = (typeof EMPLOYER_AGENCIES)[number];
const EMPLOYER_LABEL: Record<EmployerAgency, string> = { sss: 'SSS', philhealth: 'PhilHealth', pagibig: 'Pag-IBIG', bir: 'BIR' };

/**
 * T-193 S6: sets the organization's employer number and due day for ONE agency (one row per agency, company-wide: bible row 365 Q1).
 * Inserts the row when the agency has none, otherwise updates it in place. BIR has no employer number (it uses the organization's TIN).
 * Authorizes `manage_payroll_rates` first, judges the figures in words, and writes one `statutory_employer.change` audit row
 * carrying the old and the new number and due day.
 */
export function saveStatutoryEmployer(
  tx: Tx,
  actor: Actor,
  input: { agency: string; employerNo: string; dueDay: string },
): Promise<{ agency: EmployerAgency }> {
  return run(tx, async (trx) => {
    await authorize(trx, actor, CAPABILITY);
    const agency = EMPLOYER_AGENCIES.find((a) => a === input.agency);
    if (!agency) {
      throw refuse(`saveStatutoryEmployer: unknown agency "${input.agency}"`, 'Pick SSS, PhilHealth, Pag-IBIG or BIR.');
    }
    const label = EMPLOYER_LABEL[agency];
    const employerNo = normaliseEmployerNo(input.employerNo);
    if (agency === 'bir') {
      if (employerNo !== '') {
        throw refuse('saveStatutoryEmployer: BIR given an employer number', 'BIR uses the company TIN, so it has no employer number here. Leave the number blank.');
      }
    } else if (employerNo === '') {
      throw refuse(`saveStatutoryEmployer: ${agency} employer number blank`, `Enter the ${label} employer number, digits only.`);
    } else if (!/^[0-9]+$/.test(employerNo)) {
      throw refuse(`saveStatutoryEmployer: ${agency} employer number "${employerNo}" is not digits`, `The ${label} employer number must be digits only (spaces and dashes are fine, like 03-1234567-8); no letters.`);
    }
    const dayText = input.dueDay.trim();
    const dueDay = /^[0-9]{1,2}$/.test(dayText) ? Number(dayText) : NaN;
    if (!Array.from({ length: 31 }, (_, i) => i + 1).includes(dueDay)) {
      throw refuse(`saveStatutoryEmployer: due day "${dayText}" is not 1-31`, `The ${label} due day must be a whole number from 1 to 31: the day of the following month the payment is due.`);
    }
    const before = await statutoryPaymentsRepo.lockEmployer(trx, actor.orgId, agency);
    const id = await statutoryPaymentsRepo.upsertEmployer(trx, {
      orgId: actor.orgId,
      agency,
      employerNo: agency === 'bir' ? null : employerNo,
      dueDay,
      actorId: actor.personId,
    });
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'statutory_employer.change',
      storeId: null,
      entityId: id,
      before: before ? { agency, employerNo: before.employerNo, dueDay: before.dueDay } : null,
      after: { table: 'statutory_employers', event: before ? 'change' : 'add', agency, employerNo: agency === 'bir' ? null : employerNo, dueDay },
      source: 'web',
    });
    return { agency };
  });
}
