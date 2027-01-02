import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-805 slice 4 - the flavour is not on the customer's receipt: the bill's `receiptName` (what the tablet prints at payment), a reprint, the office's copy and the
 * refund slip. The saved lines, the kitchen ticket and every figure keep it. Real PostgreSQL, the sale through the real domain.
 */
import { addFlavour, startFlavourList } from '@shareat/domain';
import { recordRefund } from '../../src';
import { getSessionBill, listKitchenQueue, receiptPaperForReview, receiptPaperOf } from '../../src/pos';
import { receiptNamer } from '../../src/pos/receipt-name';
import { insOptionOffer } from '../../../db/tests/integration/_fixtures/t401-menu';
import { D1, asOrg, closeAll, manila, sell, sql, uuid, world, type World } from './_fixtures/t531-day-close';

afterAll(closeAll);

/** A choice group on the pork's variant with one value on sale at this price change. */
async function choiceOnPork(w: World, groupName: string, valueName: string, delta: string) {
  const [g] = await sql<{ id: string }[]>`
    insert into menu_option_groups (org_id, name, selection_mode, min_selections, max_selections, status, created_by)
    values (${w.orgId}, ${groupName}, 'multi', 0, 2, 'active', ${w.personId}) returning id`;
  const [v] = await sql<{ id: string }[]>`
    insert into menu_option_values (org_id, option_group_id, name, sort_order, status, created_by)
    values (${w.orgId}, ${g!.id}, ${valueName}, 0, 'active', ${w.personId}) returning id`;
  await sql`insert into menu_option_group_links (org_id, variant_id, option_group_id, min_selections, max_selections, sort_order, status, created_by)
            values (${w.orgId}, ${w.menu.pork.variantId}, ${g!.id}, 0, 2, 1, 'active', ${w.personId})`;
  await insOptionOffer(w, v!.id, delta);
  return { groupId: g!.id, valueId: v!.id };
}

async function porkWithChoices() {
  const w = await world();
  await sql`update menu_item_variants set label = 'Large' where id = ${w.menu.pork.variantId}`;
  const list = await asOrg(w.orgId, (tx) => startFlavourList(w.admin, tx));
  const garlic = await asOrg(w.orgId, (tx) => addFlavour(w.admin, { name: 'Garlic' }, tx));
  await insOptionOffer(w, garlic.id, '0.00');
  await sql`insert into menu_option_group_links (org_id, variant_id, option_group_id, min_selections, max_selections, sort_order, status, created_by)
            values (${w.orgId}, ${w.menu.pork.variantId}, ${list.id}, 0, 1, 0, 'active', ${w.personId})`;
  const old = await choiceOnPork(w, 'Flavours', 'Smoky', '0.00');
  const extra = await choiceOnPork(w, 'Add-ons', 'Cheese', '20.00');
  await new Promise((r) => setTimeout(r, 80)); // the offers are in force from the database's clock
  return { w, garlic: garlic.id, old, extra };
}

describe('the flavour on the receipt', () => {
  it('leaves the bill\'s receipt name, reprint, office copy and refund slip; stays on the bill, the kitchen ticket and the saved line', async () => {
    const { w, garlic, old, extra } = await porkWithChoices();
    let billed: Awaited<ReturnType<typeof getSessionBill>> | undefined;
    let queued: string[] = [];
    const s = await sell(w, {
      at: manila(D1, '12:00'),
      items: [{ item: w.menu.pork, qty: 2, optionValueIds: [garlic, old.valueId, extra.valueId] }],
      heads: 2,
      expectTotal: '540.00',
      pay: [{ tenderId: w.cash, amount: '540.00' }],
      afterLines: async (sessionId) => {
        billed = await asOrg(w.orgId, (tx) => getSessionBill(tx, w.counter, { storeId: w.storeId, sessionId }));
        queued = (await asOrg(w.orgId, (tx) => listKitchenQueue(tx, w.counter, { storeId: w.storeId }))).tickets.map((l) => l.name);
      },
    });
    const full = billed!.lines[0]!.name;
    for (const word of ['Large', 'Garlic', 'Smoky', 'Cheese']) expect(full).toContain(word);
    expect(billed!.lines[0]!.receiptName).toBe('Pork belly - Large + Cheese');
    expect(queued).toContain(full);

    // an old group retired later (the merge does that) is still a flavour group
    await sql`update menu_option_groups set status = 'inactive' where id = ${old.groupId}`.catch(() => sql`update menu_option_groups set status = 'retired' where id = ${old.groupId}`);
    const paper = await asOrg(w.orgId, (tx) => receiptPaperOf(tx, w.counter, { storeId: w.storeId, receiptId: s.receiptId }));
    const office = await asOrg(w.orgId, (tx) => receiptPaperForReview(tx, w.counter, { storeId: w.storeId, receiptId: s.receiptId }));
    for (const p of [paper, office]) expect(p.lines.map((l) => [l.name, l.gross])).toEqual([['Pork belly - Large + Cheese', '540.00']]);
    expect(paper.total).toBe('540.00');

    const [line] = await sql<{ id: string; name: string }[]>`select id, name from pos_sales_receipt_lines where receipt_id = ${s.receiptId}`;
    expect(line!.name).toBe(full);
    const [pay] = await sql<{ id: string }[]>`select id from pos_sales_receipt_payments where receipt_id = ${s.receiptId}`;
    const refund = await asOrg(w.orgId, (tx) =>
      recordRefund(tx, w.manager, { storeId: w.storeId, pairingId: w.pairingId, requestId: uuid(), receiptId: s.receiptId, lines: [{ receiptLineId: line!.id, qty: 1 }], payments: [{ paymentId: pay!.id, amount: '270.00' }], reason: 'Customer returned it' }),
    );
    expect(refund.slip.lines.map((l) => l.name)).toEqual(['Pork belly - Large + Cheese']);

    // a flavour renamed since: the saved name no longer matches, so it is printed as it was saved
    await sql`update menu_option_values set name = 'Roast garlic' where id = ${garlic}`;
    const later = await asOrg(w.orgId, (tx) => receiptPaperOf(tx, w.counter, { storeId: w.storeId, receiptId: s.receiptId }));
    expect(later.lines[0]!.name).toBe(full);
  });

  it('a flavour that costs extra stays on the receipt [kills: a price nobody can explain]', async () => {
    const { w, garlic } = await porkWithChoices();
    const truffle = await asOrg(w.orgId, (tx) => addFlavour(w.admin, { name: 'Truffle' }, tx));
    await insOptionOffer(w, truffle.id, '20.00');
    const named = await asOrg(w.orgId, (tx) => receiptNamer(tx, w.orgId, [{ name: '', optionValueIds: [truffle.id, garlic] }]));
    expect(named({ name: 'Pork belly + Truffle', optionValueIds: [truffle.id] })).toBe('Pork belly + Truffle');
    expect(named({ name: 'Pork belly + Garlic, Truffle', optionValueIds: [truffle.id, garlic] })).toBe('Pork belly + Truffle');
  });
});
