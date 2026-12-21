/**
 * PR 1 permanent guard for Action Capability Gates (`apps/erp/src/lib/action-capability.ts`).
 *
 * Guarantees:
 *  1. `ActionGate` renders children only when allowed (disappears completely when false — no placeholder).
 *  2. Every `'admin-pin'` entry in `ACTION_CAPABILITY` really calls `verifyAdminApproval` inside its Server Action file.
 *  3. Every PR 1 page wraps each non-PIN action control in its capability guard (stops the `verifyFacts`-checked-elsewhere bug).
 *  4. `canAct` uses non-logging `can()` and fails closed on unknown keys.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ACTION_CAPABILITY } from '../../apps/erp/src/lib/action-capability';
import { ActionGate } from '../../apps/erp/src/components/ActionGate';

const ROOT = join(import.meta.dirname, '..', '..', 'apps', 'erp', 'src');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('ActionGate', () => {
  it('renders children when allowed and completely nothing when denied', () => {
    expect(renderToStaticMarkup(h(ActionGate, { allowed: true, children: h('button', null, 'Verify') }))).toBe('<button>Verify</button>');
    expect(renderToStaticMarkup(h(ActionGate, { allowed: false, children: h('button', null, 'Verify') }))).toBe('');
  });
});

describe('ACTION_CAPABILITY invariants', () => {
  it('every admin-pin exemption actually verifies admin approval on the server', () => {
    const adminPinEntries = Object.entries(ACTION_CAPABILITY).filter(([, req]) => req === 'admin-pin');
    expect(adminPinEntries.length).toBeGreaterThanOrEqual(3);
    for (const [key] of adminPinEntries) {
      const [relFile, fnName] = key.split(':');
      const src = read(`app/${relFile}`);
      const fnStart = src.indexOf(`export async function ${fnName}(`);
      expect(fnStart, `missing ${key}`).toBeGreaterThanOrEqual(0);
      const nextFn = src.indexOf('\nexport ', fnStart + 10);
      const body = src.slice(fnStart, nextFn === -1 ? src.length : nextFn);
      expect(body, `${key} must call verifyAdminApproval`).toContain('verifyAdminApproval(');
    }
  });

  it('canAct helper uses non-logging can() and never calls authorize()', () => {
    const src = read('lib/action-access.ts').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    expect(src).toContain('can(tx, actor,');
    expect(src).not.toMatch(/\bauthorize\(/);
    expect(src).toContain('if (req === undefined) return false;');
  });
});

describe('PR 1 pages gate every non-PIN action control', () => {
  const PINNED: { page: string; mustContain: string[] }[] = [
    { page: 'app/ap/page.tsx', mustContain: ["actionsAllowed(actor, ['ap/actions.ts:recordInvoiceAction'], storeId)", "<ActionGate allowed={may['ap/actions.ts:recordInvoiceAction']}>"] },
    { page: 'app/ap/invoices/[id]/page.tsx', mustContain: ["canAct(tx, actor, 'ap/actions.ts:setInvoiceLinesAction', invoice.storeId)", "canAct(tx, actor, 'ap/actions.ts:verifyInvoiceAction', invoice.storeId)", '{invoice.status === \'pending\' && may.editLines && (', '<ActionGate allowed={invoice.status === \'pending\' && may.verify}>'] },
    { page: 'app/ap/suppliers/page.tsx', mustContain: ["actionsAllowed(actor, ['ap/actions.ts:createSupplierAction'])", "<ActionGate allowed={may['ap/actions.ts:createSupplierAction']}>"] },
    { page: 'app/ap/suppliers/[id]/page.tsx', mustContain: ["'ap/actions.ts:editSupplierAction'", "'ap/actions.ts:recordPaymentAction'", "<ActionGate allowed={may['ap/actions.ts:editSupplierAction']}>", "{openItems.length > 0 && may['ap/actions.ts:recordPaymentAction'] && ("] },
    { page: 'app/expenses/[id]/page.tsx', mustContain: ["canAct(tx, actor, 'expenses/actions.ts:approveExpenseAction', expense.storeId)", "expense.createdBy === actor.personId ? 'edit_own_expense' : 'edit_any_expense'", '<ActionGate allowed={may.editOrDelete}>', '<ActionGate allowed={may.approve}>', '{isDraft && may.editOrDelete && ('] },
    { page: 'app/cash-requests/page.tsx', mustContain: ["actionsAllowed(actor, ['cash-requests/actions.ts:createRequestAction'], storeId)", "<ActionGate allowed={may['cash-requests/actions.ts:createRequestAction']}>"] },
    { page: 'app/cash-requests/[id]/page.tsx', mustContain: ["'cash-requests/actions.ts:decideAction'", "'cash-requests/actions.ts:cancelAction'", "req.status === 'requested' && may['cash-requests/actions.ts:decideAction']", "req.status === 'approved' && may['cash-requests/actions.ts:decideAction']", "req.status === 'released' && may['cash-requests/actions.ts:decideAction']", "(req.status === 'requested' || req.status === 'approved') && may['cash-requests/actions.ts:cancelAction']"] },
  ];

  for (const p of PINNED) {
    it(`${p.page} gates all non-PIN actions`, () => {
      const src = read(p.page);
      for (const s of p.mustContain) expect(src, `${p.page}: ${s}`).toContain(s);
    });
  }
});
