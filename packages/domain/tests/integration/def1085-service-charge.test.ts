import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
/**
 * DEF-1085 - a store charge marked "Service charge for staff" posts to 2160, not 4500.
 * Real Postgres through the T-531 / T-627 / T-776 fixtures.
 *
 * NOT RUN in the build environment (no TEST_DATABASE_URL available there); every inserted row
 * goes through the domain functions or matches the table CHECK constraints.
 */
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { AuthorizationError } from '@shareat/auth';
import { verifySalesDay } from '@shareat/domain';
import { recordRefund } from '../../src';
import { createChargeOption, setStoreCharge, updateChargeOption } from '../../src/pos/charge-options';
import { D1, D2, asOrg, close, closeAll, journalLines, manila, pinOf, sell, sql, uuid, world, type World } from './_fixtures/t531-day-close';
import { fixture } from './_fixtures/t525-pos';

afterAll(closeAll);

async function chargeOn(
  w: World,
  name: string,
  v: { amount?: string; percent?: string; isServiceCharge?: boolean },
) {
  const { id: optionId } = await asOrg(w.orgId, (tx) =>
    createChargeOption(tx, w.admin, {
      name,
      ...(v.percent === undefined ? { valueType: 'amount', amount: v.amount } : { valueType: 'percent', percent: v.percent }),
      perUnit: false,
      ...(v.isServiceCharge === undefined ? {} : { isServiceCharge: v.isServiceCharge }),
    }),
  );
  await asOrg(w.orgId, (tx) => setStoreCharge(tx, w.admin, { storeId: w.storeId, chargeOptionId: optionId, on: true }));
  const [row] = await sql<{ id: string; is_service_charge: boolean }[]>`
    select id, is_service_charge from pos_charge_presets where charge_option_id = ${optionId} and store_id = ${w.storeId}`;
  return { optionId, presetId: row!.id, isServiceCharge: row!.is_service_charge };
}

describe('DEF-1085 service charge flag, snapshot, posting, refund, and void', () => {
  it('defaults to false, mirrors to store presets, and gates edits on manage_menu', async () => {
    const f = await fixture();
    const { id: unmarkedId } = await asOrg(f.orgId, (tx) =>
      createChargeOption(tx, f.admin, { name: 'Leftover', amount: '50.00', perUnit: false, valueType: 'amount' }),
    );
    const [unmarked] = await sql<{ is_service_charge: boolean }[]>`select is_service_charge from charge_options where id = ${unmarkedId}`;
    expect(unmarked!.is_service_charge).toBe(false);

    // Wrong role refused (cashier / counter cannot edit brand charge options).
    await expect(
      asOrg(f.orgId, (tx) =>
        createChargeOption(tx, f.counter, { name: 'Service charge', percent: '10', valueType: 'percent', isServiceCharge: true }),
      ),
    ).rejects.toBeInstanceOf(AuthorizationError);

    // Cross-org admin cannot update another org's option.
    const other = await fixture();
    await expect(
      asOrg(other.orgId, (tx) =>
        updateChargeOption(tx, other.admin, { chargeOptionId: unmarkedId, amount: '50.00', isServiceCharge: true }),
      ),
    ).rejects.toThrow();

    // Admin sets flag and mirror updates.
    await asOrg(f.orgId, (tx) => setStoreCharge(tx, f.admin, { storeId: f.storeId, chargeOptionId: unmarkedId, on: true }));
    await asOrg(f.orgId, (tx) =>
      updateChargeOption(tx, f.admin, { chargeOptionId: unmarkedId, amount: '50.00', isServiceCharge: true }),
    );
    const [preset] = await sql<{ is_service_charge: boolean }[]>`
      select is_service_charge from pos_charge_presets where charge_option_id = ${unmarkedId} and store_id = ${f.storeId}`;
    expect(preset!.is_service_charge).toBe(true);
  });

  it('snapshots is_service_charge onto the bill and receipt so later edits do not change old bills', async () => {
    const w = await world();
    const sc = await chargeOn(w, 'Service charge', { percent: '10', isServiceCharge: true });
    const other = await chargeOn(w, 'Leftover', { amount: '50.00' });

    // 4 pork = 1,000.00; SC 10% = 100.00; leftover = 50.00; total due = 1,150.00.
    const s = await sell(w, {
      at: manila(D1, '19:00'),
      items: [{ item: w.menu.pork, qty: 4 }],
      expectTotal: '1000.00',
      charges: [{ presetId: sc.presetId }, { presetId: other.presetId }],
      pay: [{ tenderId: w.cash, amount: '1150.00' }],
    });

    // Flip the setting AFTER the bill is paid.
    await asOrg(w.orgId, (tx) =>
      updateChargeOption(tx, w.admin, { chargeOptionId: sc.optionId, valueType: 'percent', percent: '10', isServiceCharge: false }),
    );
    await asOrg(w.orgId, (tx) =>
      updateChargeOption(tx, w.admin, { chargeOptionId: other.optionId, valueType: 'amount', amount: '50.00', isServiceCharge: true }),
    );

    const rows = await sql<{ name: string; is_service_charge: boolean; amount: string }[]>`
      select name, is_service_charge, amount::text from pos_sales_receipt_charges where receipt_id = ${s.receiptId} order by charge_no`;
    expect(rows).toEqual([
      { name: 'Service charge', is_service_charge: true, amount: '100.00' },
      { name: 'Leftover', is_service_charge: false, amount: '50.00' },
    ]);

    const c = await close(w, manila(D1, '22:30'), await pinOf(w, w.manager.personId));
    const [day] = await sql<{ service_charge: string; other_charges: string }[]>`
      select service_charge::text, other_charges::text from sales_days where id = ${c.salesDayId!}`;
    expect(day).toEqual({ service_charge: '100.00', other_charges: '50.00' });

    const verified = await asOrg(w.orgId, (tx) => verifySalesDay(tx, w.admin, c.salesDayId!));
    const lines = await journalLines(verified.journalEntryId);
    expect(lines.find((l) => l.code === '2160')).toMatchObject({ debit: '0.00', credit: '100.00' });
    expect(lines.find((l) => l.code === '4500')).toMatchObject({ debit: '0.00', credit: '50.00' });
    expect(lines.find((l) => l.code === '1110')).toMatchObject({ debit: '1150.00', credit: '0.00' });
    expect(lines.find((l) => l.code === '4100')).toMatchObject({ debit: '0.00', credit: '1000.00' });
    // Repeating verify posts once.
    const again = await asOrg(w.orgId, (tx) => verifySalesDay(tx, w.admin, c.salesDayId!));
    expect(again.created).toBe(false);
    expect(again.journalEntryId).toBe(verified.journalEntryId);
  });

  it('refunds a marked service charge against 2160 (not 4950) on a later zero-sale day', async () => {
    const w = await world();
    const sc = await chargeOn(w, 'Service charge', { percent: '10', isServiceCharge: true });
    const s = await sell(w, {
      at: manila(D1, '19:00'),
      items: [{ item: w.menu.pork, qty: 4 }],
      expectTotal: '1000.00',
      charges: [{ presetId: sc.presetId }],
      pay: [{ tenderId: w.cash, amount: '1100.00' }],
    });
    const c1 = await close(w, manila(D1, '22:30'), await pinOf(w, w.manager.personId));
    await asOrg(w.orgId, (tx) => verifySalesDay(tx, w.admin, c1.salesDayId!));

    const [line] = await sql<{ id: string }[]>`select id from pos_sales_receipt_lines where receipt_id = ${s.receiptId}`;
    const [pay] = await sql<{ id: string }[]>`select id from pos_sales_receipt_payments where receipt_id = ${s.receiptId}`;
    const managerPin = await pinOf(w, w.manager.personId);
    const refund = await asOrg(w.orgId, (tx) =>
      recordRefund(tx, w.counter, {
        storeId: w.storeId,
        pairingId: w.pairingId,
        requestId: uuid(),
        receiptId: s.receiptId,
        lines: [{ receiptLineId: line!.id, qty: 4 }],
        payments: [{ paymentId: pay!.id, amount: '1100.00' }],
        refundCharges: true,
        reason: 'Wrong table billed',
        approval: { pin: managerPin },
      }),
    );
    const [refRow] = await sql<{ charges_amount: string; service_charge_refunded: string }[]>`
      select charges_amount::text, service_charge_refunded::text from pos_refunds where id = ${refund.id}`;
    expect(refRow).toEqual({ charges_amount: '100.00', service_charge_refunded: '100.00' });

    const c2 = await close(w, manila(D2, '22:30'), await pinOf(w, w.manager.personId));
    expect(c2.salesDayId).toBeNull();
    const excessLines = await sql<{ code: string; debit: string; credit: string }[]>`
      select a.code, l.debit::text, l.credit::text
        from journal_entries e
        join journal_lines l on l.entry_id = e.id
        join accounts a on a.id = l.account_id
       where e.source_type = 'pos_refund_excess' and e.org_id = ${w.orgId}
       order by a.code`;
    expect(excessLines).toEqual([
      { code: '1110', debit: '0.00', credit: '1100.00' },
      { code: '2160', debit: '100.00', credit: '0.00' },
      { code: '4950', debit: '1000.00', credit: '0.00' },
    ]);
  });

  it('enforces pos_refunds_service_charge_refunded_check and finite check', async () => {
    const w = await world();
    const sc = await chargeOn(w, 'Service charge', { amount: '100.00', isServiceCharge: true });
    const s = await sell(w, {
      at: manila(D1, '19:00'),
      items: [{ item: w.menu.pork, qty: 1 }],
      expectTotal: '250.00',
      charges: [{ presetId: sc.presetId }],
      pay: [{ tenderId: w.cash, amount: '350.00' }],
    });
    await expect(
      sql`insert into pos_refunds (org_id, store_id, terminal_id, parent_receipt_id, refund_seq, total, charges_amount, service_charge_refunded, reason, approved_by, recorded_by, request_id)
          values (${w.orgId}, ${w.storeId}, ${w.terminalId}, ${s.receiptId}, 99, 350.00, 100.00, 100.01, 'bad', ${w.manager.personId}, ${w.counter.personId}, ${uuid()})`,
    ).rejects.toMatchObject({ code: '23514' });
  });
});
