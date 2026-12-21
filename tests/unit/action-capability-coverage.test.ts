/**
 * PR 1 permanent guard for Action Capability Gates (`apps/erp/src/lib/action-capability.ts`).
 *
 * Guarantees:
 *  1. `ActionGate` renders children only when allowed (disappears completely when false — no placeholder).
 *  2. Every PIN-verified destructive action (`PIN_VERIFIED_ACTIONS`) really calls `verifyAdminApproval` in its body (comments stripped).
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

const PIN_VERIFIED_ACTIONS = ['ap/actions.ts:voidInvoiceAction', 'ap/actions.ts:voidPaymentAction', 'expenses/actions.ts:voidExpenseAction'] as const;

function fnBody(key: string): string {
  const [relFile, fnName] = key.split(':');
  const src = read(`app/${relFile}`);
  const fnStart = src.indexOf(`export async function ${fnName}(`);
  if (fnStart < 0) throw new Error(`missing ${key}`);
  const nextFn = src.indexOf('\nexport ', fnStart + 10);
  return src.slice(fnStart, nextFn === -1 ? src.length : nextFn);
}

describe('ActionGate', () => {
  it('renders children when allowed and completely nothing when denied', () => {
    expect(renderToStaticMarkup(h(ActionGate, { allowed: true, children: h('button', null, 'Verify') }))).toBe('<button>Verify</button>');
    expect(renderToStaticMarkup(h(ActionGate, { allowed: false, children: h('button', null, 'Verify') }))).toBe('');
  });
});

describe('ACTION_CAPABILITY invariants', () => {
  it('every PIN-verified destructive action actually verifies admin approval on the server', () => {
    expect(PIN_VERIFIED_ACTIONS).toHaveLength(3);
    for (const key of PIN_VERIFIED_ACTIONS) {
      const body = fnBody(key).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
      expect(body, `${key} must call verifyAdminApproval`).toContain('verifyAdminApproval(');
    }
  });

  it('pins the capability each destructive / multi-capability control is shown for', () => {
    expect(ACTION_CAPABILITY['ap/actions.ts:verifyInvoiceAction']).toBe('verify_supplier_invoice');
    expect(ACTION_CAPABILITY['ap/actions.ts:recordInvoiceExpenseAction']).toEqual({ allOf: ['create_expense', 'approve_expense'] });
    expect(ACTION_CAPABILITY['cash-requests/actions.ts:decideAction']).toBe('approve_expense');
    expect(ACTION_CAPABILITY['ap/actions.ts:voidInvoiceAction']).toBe('void_supplier_invoice');
    expect(ACTION_CAPABILITY['ap/actions.ts:voidPaymentAction']).toBe('record_ap_payment');
    expect(ACTION_CAPABILITY['expenses/actions.ts:voidExpenseAction']).toBe('void_expense');
  });

  it('every map key names an existing exported function in its actions file', () => {
    for (const key of Object.keys(ACTION_CAPABILITY)) expect(() => fnBody(key), key).not.toThrow();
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
    { page: 'app/ap/invoices/[id]/page.tsx', mustContain: ["canAct(tx, actor, 'ap/actions.ts:setInvoiceLinesAction', invoice.storeId)", "canAct(tx, actor, 'ap/actions.ts:verifyInvoiceAction', invoice.storeId)", '{invoice.status === \'pending\' && may.editLines && (', "{invoice.status !== 'voided' && may.voidInvoice && (", '<ActionGate allowed={invoice.status === \'pending\' && may.verify}>'] },
    { page: 'app/ap/suppliers/page.tsx', mustContain: ["actionsAllowed(actor, ['ap/actions.ts:createSupplierAction'])", "<ActionGate allowed={may['ap/actions.ts:createSupplierAction']}>"] },
    { page: 'app/ap/suppliers/[id]/page.tsx', mustContain: ["'ap/actions.ts:editSupplierAction'", "'ap/actions.ts:recordPaymentAction'", "<ActionGate allowed={may['ap/actions.ts:editSupplierAction']}>", "{openItems.length > 0 && may['ap/actions.ts:recordPaymentAction'] && ("] },
    { page: 'app/expenses/[id]/page.tsx', mustContain: ["canAct(tx, actor, 'expenses/actions.ts:approveExpenseAction', expense.storeId)", "editCapabilityFor(expense, actor)", "canAct(tx, actor, 'expenses/actions.ts:voidExpenseAction', expense.storeId)", '{isPosted && mayVoid && (', '<ActionGate allowed={may.editOrDelete}>', '<ActionGate allowed={may.approve}>', '{isDraft && may.editOrDelete && ('] },
    { page: 'app/cash-requests/page.tsx', mustContain: ["actionsAllowed(actor, ['cash-requests/actions.ts:createRequestAction'], storeId)", "actions={may['cash-requests/actions.ts:createRequestAction'] ?", '</FormModal> : undefined'] },
    { page: 'app/cash-requests/[id]/page.tsx', mustContain: ["'cash-requests/actions.ts:decideAction'", "'cash-requests/actions.ts:cancelAction'", "req.status === 'requested' && may['cash-requests/actions.ts:decideAction']", "req.status === 'approved' && may['cash-requests/actions.ts:releaseAction']", "req.status === 'released' && may['cash-requests/actions.ts:settleAction']", "(req.status === 'requested' || req.status === 'approved') && may['cash-requests/actions.ts:cancelAction']"] },
  ];

  for (const p of PINNED) {
    it(`${p.page} gates all non-PIN actions`, () => {
      const src = read(p.page);
      for (const s of p.mustContain) expect(src, `${p.page}: ${s}`).toContain(s);
    });
  }
});

describe('every *Action a pinned page imports is gated or explicitly allow-listed', () => {
  const ALLOW: Record<string, Record<string, string>> = {
    'app/ap/invoices/[id]/page.tsx': {
      recordInvoiceExpensesBatchAction: 'gated by canBatch (create_expense + approve_expense probed at the store)',
      voidPaymentAction: 'gated per payment by canVoid (record_ap_payment at the payment store + transfer_funds at the account store)',
    },
    'app/ap/suppliers/[id]/page.tsx': {
      autoAllocatePaymentAction: 'previewAction inside the Record payment modal, already gated by recordPaymentAction (same record_ap_payment)',
    },
  };
  const PAGES = ['app/ap/page.tsx', 'app/ap/invoices/[id]/page.tsx', 'app/ap/suppliers/page.tsx', 'app/ap/suppliers/[id]/page.tsx', 'app/expenses/[id]/page.tsx', 'app/cash-requests/page.tsx', 'app/cash-requests/[id]/page.tsx'];
  for (const page of PAGES) {
    it(page, () => {
      const src = read(page);
      const names = new Set<string>();
      for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']*actions)'/g)) {
        for (const n of m[1]!.split(',').map((x) => x.trim()).filter((x) => /Action$/.test(x))) names.add(n);
      }
      expect(names.size).toBeGreaterThan(0);
      for (const n of names) {
        if (ALLOW[page]?.[n]) continue;
        const gated = Object.keys(ACTION_CAPABILITY).some((k) => k.endsWith(`:${n}`) && src.includes(`'${k}'`));
        // Draft edit/delete are gated through the domain's window-aware editCapabilityFor, not the map.
        const viaEdit = (n === 'updateDraftAction' || n === 'deleteDraftAction') && src.includes('editCapabilityFor(expense, actor)');
        expect(gated || viaEdit, `${page}: ${n} is neither gated nor allow-listed`).toBe(true);
      }
    });
  }
});
