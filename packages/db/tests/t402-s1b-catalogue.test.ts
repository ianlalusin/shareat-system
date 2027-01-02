import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
// The catalogue is a PURE module (no db import): this file must run before any migration (unit project).
import {
  AUDIT_CATALOGUE,
  catalogueEntry,
  catalogueProblems,
  retentionFor,
  severityFor,
  type CatalogueEntry,
} from '../src/audit/catalogue';

/**
 * T-402 S1b - the event catalogue (docs/tasks/402-activity-log.md R2, R3, R4, R7, R8, R13, Invariants 4, 9, 10, 13).
 * TESTER, not BUILDER. Red today: packages/db/src/audit/catalogue.ts does not exist (module not found), so every
 * case here is red for that one reason until the builder writes it.
 *
 * NAMES THE BUILDER MUST MATCH (packages/db/src/audit/catalogue.ts):
 *   AUDIT_CATALOGUE: readonly CatalogueEntry[]   { action, category, sensitivity, retention, scope: 'store'|'org',
 *       actor: 'person'|'system'|'either', viewers: 'store'|'admin', entity, owner, reserved, clientSources: readonly string[] }
 *   catalogueEntry(action): CatalogueEntry | undefined
 *   retentionFor(category, sensitivity): 'r10y' | 'r2y'     (R7)
 *   severityFor(sensitivity): 2 | 4 | 5 | 6                 (R4)
 *   catalogueProblems(entries, writtenActions: ReadonlySet<string>): string[]   (the build guard, Invariant 9; [] = clean)
 */
const ROOT = join(__dirname, '..', '..', '..');
const SKIP = new Set(['node_modules', '.next', 'dist', 'tests', 'migrations', '.git']);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** Same scan as tests/unit/t402-s1a-action-coverage.test.ts: every action string a writer passes. */
function writtenActions(): { actions: Map<string, string[]>; dynamic: string[] } {
  const files = [join(ROOT, 'packages'), join(ROOT, 'apps'), join(ROOT, 'scripts')].flatMap((d) => walk(d));
  const actions = new Map<string, string[]>();
  const dynamic: string[] = [];
  const add = (a: string, f: string) => actions.set(a, [...(actions.get(a) ?? []), relative(ROOT, f)]);
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    if (/auditLogRepo\.append(System)?\(/.test(text)) {
      for (const m of text.matchAll(/^\s*action:\s*([^\n]*)$/gm)) {
        const expr = m[1]!.includes('?') ? m[1]!.slice(m[1]!.indexOf('?')) : m[1]!;
        const quoted = [...expr.matchAll(/'([a-z][a-z0-9_.]*)'/g)].map((q) => q[1]!);
        if (quoted.length === 0 && !/^string[,\s]/.test(m[1]!.trim())) dynamic.push(`${relative(ROOT, f)}: action: ${m[1]}`);
        for (const q of quoted) add(q, f);
      }
    }
    for (const m of text.matchAll(/\baudit\(\s*\w+\s*,\s*\w+\s*,\s*'([a-z][a-z0-9_.]*)'/g)) add(m[1]!, f);
  }
  return { actions, dynamic };
}

/** The 48 actions written today, with the labels migration 0197 copied them under (S1a audit, byte-identical, Invariants 10 and 13). */
const LEGACY: Readonly<Record<string, string>> = {
  reopen_pin_sign_in: 'security/high', set_supplier_credit_terms: 'money/normal', set_supplier_status: 'money/normal',
  set_supplier_bank_account: 'money/high', set_supplier_counterparty_store: 'money/normal', set_channel_payout: 'money/high',
  set_customer_status: 'customer/normal', change_item_base_unit: 'stock/normal', set_item_purchase_unit: 'stock/normal',
  rename_item: 'stock/normal', retire_item: 'stock/normal', restore_item: 'stock/normal', set_staff_code: 'security/high',
  link_store_to_pos: 'settings/normal', unlink_store_from_pos: 'settings/normal', create_tender: 'money/normal',
  update_tender: 'money/normal', reactivate_tender: 'money/normal', retire_tender: 'money/normal', edit_sales_day: 'money/high',
  reimport_sales_day: 'money/high', set_platform_sales: 'money/normal', 'dual_run.compare': 'money/normal',
  master_data_load: 'data/high', menu_category_create: 'menu_price/normal', menu_category_edit: 'menu_price/normal',
  menu_item_create: 'menu_price/normal', menu_item_edit: 'menu_price/normal', menu_variant_create: 'menu_price/normal',
  menu_variant_edit: 'menu_price/normal', menu_offer_set: 'menu_price/high', menu_offer_cancel: 'menu_price/high',
  menu_offer_withdraw: 'menu_price/high', menu_option_offer_cancel: 'menu_price/high', menu_depletion_rule_set: 'stock/high',
  menu_depletion_rule_cancel: 'stock/high', menu_item_request: 'menu_price/normal', menu_item_request_approve: 'menu_price/normal',
  menu_item_request_duplicate: 'menu_price/normal', menu_item_request_reject: 'menu_price/normal',
  menu_item_request_withdraw: 'menu_price/normal', menu_option_group_create: 'menu_price/normal',
  menu_option_group_edit: 'menu_price/normal', menu_option_group_link: 'menu_price/normal', menu_option_group_unlink: 'menu_price/normal',
  recode_item: 'stock/normal', // one-time T-386 S5 recode script rows live in production; reserved (no caller)
  menu_option_value_create: 'menu_price/normal', menu_option_value_edit: 'menu_price/normal', menu_package_refills_set: 'menu_price/normal',
};

const CATEGORIES = ['security', 'order', 'money', 'menu_price', 'stock', 'staff', 'settings', 'data', 'customer'];
const SENSITIVITIES = ['critical', 'high', 'normal', 'low'];

/** Independent restatement of R7 (so the catalogue's own function is not checked against itself). */
function expectedRetention(category: string, sensitivity: string): 'r10y' | 'r2y' {
  if (['money', 'order', 'menu_price', 'customer'].includes(category)) return 'r10y';
  if (sensitivity === 'critical' || sensitivity === 'high') return 'r10y';
  return sensitivity === 'low' ? 'r2y' : 'r10y';
}

describe('T-402 S1b - the catalogue is closed, typed and in one file (R2, R3, R4)', () => {
  it('has roughly the specified size (~95 entries; the 22 existing + ~33 S2/S3 + ~40 reserved) and every entry has every field', () => {
    expect(AUDIT_CATALOGUE.length).toBeGreaterThanOrEqual(90);
    expect(AUDIT_CATALOGUE.length).toBeLessThanOrEqual(506); // 504 -> 506 (T-808: expense_budget.set, expense_budget.removed, measured 506). 502 -> 504 (T-807: ai_model.price_set, ai_model.replaced). 499 -> 502 (T-801: voucher.terms_changed, terms_template_saved, terms_template_retired). 498 -> 499 (T-778 WO-6a: online_ordering.settings_set). 497 -> 498 (T-778 WO-33: site_order.contacts_cleared, merged over main with 497, 27 Dec 2026). 496 -> 497 (T-777 WO-30: replay.cash_transfer_landed, 27 Dec 2026). 493 -> 496 (T-778 WO-5: site_order.status_changed + .payment_confirmed + .payment_unconfirmed, 27 Dec 2026). 492 -> 493 (T-785 S4: stock.taken_out, 26 Dec 2026). 490 -> 492 (T-777 S6: replay.cash_request_landed + replay.requester_linked, 26 Dec 2026). 488 -> 489 (T-785 S3: pos_tablet.stockroom_set). 485 -> 488 (T-785 S2: stock.put_away, stock.put_away_decided, store.receiving_alert_set). Before: 483 -> 484 (T-787: pos.paid_with_pending_orders). 482 -> 483 (T-777: money_account.v1_copied, 24 Dec 2026). 479 -> 482 (T-783: cutover.count_locked + cutover.count_unlocked + stock.count_zeros_saved, 23 Dec 2026). 474 -> 479 (T-779 WO-15: checklist.template_saved, .submitted, .sent_back, .resubmitted, .accepted, 23 Dec 2026). 473 -> 474 (T-775: pos.session_details_set, merged over main with 473, 23 Dec 2026). 472 -> 473 (stock.count_auto_cancelled: the count time-limit sweep, 22 Dec 2026). 471 -> 472 (T-771 A: attendance.config_created, 21 Dec 2026). 468 -> 471 (T-752: ai_knowledge.saved + ai_knowledge.approved + ai_knowledge.retired, merged over main with 468 entries, 21 Dec 2026). 456 -> 459 (T-752: same three, 20 Dec 2026, branch value before merge). 467 -> 468 (T-759: credential.invite_link_made, merged over main with 467 entries, 21 Dec 2026). 456 -> 457 (T-759: credential.invite_link_made, 20 Dec 2026, branch value before merge). 465 -> 467 (T-754: store_scope.granted + store_scope.removed, merged over main with 465 entries, 21 Dec 2026). 456 -> 458 (T-754: store_scope.granted + store_scope.removed, 19 Dec 2026, branch value before merge). 464 -> 465 (T-755 S2: pos_events.offline_actor, merged over main with 464 entries, 20 Dec 2026). 460 -> 464 (T-766 S2: clock_terminal.switched_on + clock_terminal.switched_off + clock_terminal.renamed + clock_terminal.revoked, 20 Dec 2026). 456 -> 460 (T-766 S1: tablet_link.requested + tablet_link.declined + tablet_link.contested + pos_tablet.pos_set, 20 Dec 2026). 453 -> 456 (T-742: pos.approval_requested + pos.approval_approved + pos.approval_declined, 18 Dec 2026). 451 -> 453 (T-741 S3: reason_option.created + reason_option.updated, merged over main with 451 entries, 18 Dec 2026). 450 -> 451 (T-741 S1: lobby.settings_set, 18 Dec 2026). 449 -> 450 (T-701 S3: price_list.default_rule_set, 17 Dec 2026). 446 -> 449 (T-738 S3: diner_bill_request.requested + .cancelled + pos.bill_request_closed, 17 Dec 2026). 445 -> 446 (merge over main: T-735 replay.drift_dismissed + T-734 S5 replay.loyalty_log_archived, 446 entries, 16 Dec 2026). 444 -> 445 (T-734 S5: replay.loyalty_log_archived, 16 Dec 2026). 431 -> 444 (T-734: loyalty.* x12 + loyalty.member_password_changed, merged over main with 431 entries, 16 Dec 2026).  Before: 426 -> 431 (T-732: replay.supplier_invoice_landed + replay.expense_landed + replay.supplier_payment_landed + ap_invoice.verified_by_replay + replay.verify_old_bills_changed, merged over main with 426 entries, 16 Dec 2026). // 423 -> 426 (T-733: pos.diner_call_acknowledged + pos.diner_griller_confirmed + pos.diner_griller_declined, re-measured after rebase onto main). 421 -> 423 (T-731: diner_feedback.alert_acknowledged + diner_app.review_link_set, merged over main). 419 -> 421 (T-723: pos.diner_request_confirmed + pos.diner_request_declined, merged over main with 419 entries incl. T-726 replay.remittance_landed, 16 Dec 2026). 418 -> 419 (T-726: replay.remittance_landed). // 416 -> 418 (T-722: menu_item.photo_set + menu_item.photo_removed, merged over main with 416 entries, 16 Dec 2026). 412 -> 416 (T-729: voucher.* x4 over main with 412 entries, merged 16 Dec 2026). 411 -> 412 (T-728: item.barcode_set, 15 Dec 2026). 411 -> 415 (T-729 alone: voucher.issued + voucher.cancelled + voucher.redeemed + voucher.freed, 16 Dec 2026). Before: 406 -> 411 (T-727: diner_join.cleared + diner_app.store_set + diner_banner.created + diner_banner.updated + diner_banner.deactivated, 15 Dec 2026); 404 -> 406 (T-721: diner_join.issued + diner_join.reissued, 14 Dec 2026, merged over main with 404 entries before); 402 -> 404 (T-725: replay.sales_day_landed + replay.wiped, 14 Dec 2026, re-measured: 404 entries); 400 -> 402 (T-716: order_wastage.resolved_by_settlement + order_wastage.reopened_by_settlement_void, 13 Dec 2026, re-measured: 402 entries); 399 -> 400 (merge: T-707 v1_erp_link.saved + T-718 price_list.renamed, re-measured: 400 entries); 398 -> 399 (T-718: price_list.renamed, 13 Dec 2026, re-measured: 399 entries); 396 -> 398 (T-715: customer.retired + customer.reactivated, 13 Dec 2026, re-measured: 398 entries); 395 -> 396 (T-713: customer.price_list_set, 13 Dec 2026, re-measured: 396 entries); 393 -> 395 (T-705: settlement_loan.dock_statement_recorded + settlement_loan.dock_statement_reversed, 12 Dec 2026, re-measured: 395 entries); 390 -> 393 (T-695: capability.grant_revoked + position_default.set + permissions.reset_applied, merged with main, 12 Dec 2026, re-measured: 393 entries); 389 -> 390 (merge of T-696 S1: item.sellability_set, 12 Dec 2026, re-measured: 390 entries); 388 -> 389 (T-698: settlement_day.booked_out_of_order, merged with T-693/T-694, 12 Dec 2026, re-measured: 389 entries); 381 -> 388 (T-693/T-694: 7 onboard/licence events); 379 -> 381 (T-659 S4 fix pass: face.consent_given + face.override_approved, 10 Dec 2026); 377 -> 379 (merge of T-688: capability.blocked + capability.unblocked); 371 -> 377 (T-659 S3, merged back after the T-681 S3 merge took main's ceiling: attendance.face_punch_approved, attendance.face_punch_rejected, attendance.punch_photo_viewed, attendance.punch_photo_view_refused, attendance.face_photos_purged, attendance.clock_mode_changed, 7 Dec 2026, re-measured: 377 entries); 368 -> 371 (T-681 S3: pos.change_requested + pos.change_approved + pos.change_rejected, 7 Dec 2026); 360 -> 367 (T-676: pos.cashier_session_limit_set; T-678: salary_advance.recorded/override/voided/repaid_cash, salary_advance_policy.set, payroll.advance_amount_set, position_default.backfilled, 5 Dec 2026); 358 -> 360 (T-673 S2: menu.sold_out_auto_set, menu.sold_out_auto_cleared, 4 Dec 2026); 357 -> 358 (T-673 S1 fix: pos.sale_stock_late_replay, 3 Dec 2026, re-measured: 357 entries before); 354 -> 357 (T-673 S1: pos.sale_stock_short, pos.sale_stock_failed, pos.sale_stock_needs_setup, 3 Dec 2026, re-measured: 354 entries before); 353 -> 354 (T-671 S1: pos.heads_unlocked, 2 Dec 2026, re-measured: 353 entries before); 352 -> 353 (T-669 S2: pos.refill_timings_set, merged over main with 352 entries before); 351 -> 352 (PR #419: pos.receipt_reprinted, 1 Dec 2026, re-measured: 351 entries before); 348 -> 351 (T-659 S1: attendance.face_enrolled, face_revoked, face_notice_published, merged over main with 348 entries before, 1 Dec 2026); 347 -> 348 (T-667 S5: pos_tablet.renamed, 1 Dec 2026, re-measured: 347 entries before); 345 -> 347 (T-654 S2: menu.sold_out_set + menu.sold_out_cleared, merged over S1 with 345 entries before, 29 Nov 2026); 337 -> 345 (T-654: seven social_* actions + social_message.send_resolved, measured 345, 29 Nov 2026); 336 -> 337 (T-655: pos.stand_renamed, re-measured: 336 entries before, 29 Nov 2026); 334 -> 336 (T-653: menu_flavours_allowed_set + menu_flavours_merged); 330 -> 334 (T-651: menu.categories_reordered + menu.items_reordered + menu.variants_reordered + menu.option_values_reordered, merged over main 506de1c with 330 entries before, 28 Nov 2026); 329 -> 330 (T-649: price_list.default_set, 28 Nov 2026, re-measured: 329 entries before); 328 -> 329 (T-636: person.statutory_deduction_set, merged over main b9f26bd with 328 entries before, 26 Nov 2026); 324 -> 328 (T-634: charge_option.created + charge_option.updated + charge_option.retired + charge_option.reactivated, merged over main f001728 with 324 entries before, 26 Nov 2026); 317 -> 324 (T-640: ai_key.saved + ai_key.removed + ai_model.activated + ai_model.deactivated + ai_model.order_set + ai_settings.changed + ai_store_switch.set, 25 Nov 2026, re-measured on main 83f8faa with 317 entries before); 316 -> 317 (T-638: item_pricing.set, merged over main 1e78e78 with 316 entries before); 312 -> 316 (T-637: document_kind.created + document_kind.renamed + document_kind.retired + document_kind.reactivated, merged over main b703571 with 312 entries before); 311 -> 312 (T-633: pos.stand_retired, merged over main b6c54ab with 311 entries before); 308 -> 311 (T-635: production.slicing_confirmed + production.slicing_unconfirmed + slicer_rate.set, 25 Nov 2026, re-measured: 308 entries before); 304 -> 308 (T-629: payment_option.created + payment_option.updated + payment_option.retired + payment_option.reactivated, 23 Nov 2026, re-measured: 304 entries before); 297 -> 304 (T-628: pos.reservation_created + pos.reservation_status_set + pos.deposit_taken + pos.deposit_applied + pos.deposit_voided + pos.deposit_refunded + pos.deposit_kept, 22 Nov 2026, re-measured: 297 entries before); 293 -> 297 (T-627: pos.charge_preset_set + pos.charge_preset_retired + pos.charge_added + pos.charge_removed, 22 Nov 2026, re-measured: 293 entries before); 292 -> 293 (T-623: pos.payment_checked, 21 Nov 2026, merged over main with 292 entries before); 291 -> 292 (T-622: pos.discount_preset_retired, 21 Nov 2026, re-measured: 291 entries before); 290 -> 291 (T-619: credential.pin_reset_on_promotion, 22 Nov 2026, re-measured: 290 entries before); 289 -> 290 (T-598 S4: supplier.renamed, DEF-507, re-measured: 289 entries before); 286 -> 289 (T-612: account.activated + account.suspended + account.reinstated, 20 Nov 2026, merged over main with 286 entries before); 285 -> 286 (T-611 S1: settings.copied, merged over main 7896c9f: 285 entries before); 284 -> 285 (T-609: employment.access_revoked, 19 Nov 2026, merged over main 7787c0a: 284 entries before); 283 -> 284 (T-534 S4: pos.refund_recorded, 19 Nov 2026, re-measured: 283 entries before); 282 -> 283 (T-534 S3: pos.tender_corrected, 19 Nov 2026, re-measured: 282 entries before); 280 -> 282 (T-534 S2: pos.conversion_recorded + pos.conversion_voided, 19 Nov 2026, re-measured: 280 entries before); 279 -> 280 (T-606 S4: sales_channel.receivable_moved, 18 Nov 2026, re-measured: 279 entries before); 278 -> 279 (T-603 S1: credential.pin_set_refused, 18 Nov 2026, re-measured by this test failing at 279: 278 entries before); 271 -> 278 (T-584: +7 document audit actions, re-measured); earlier: 270 -> 271 (T-533 S1: pos.store_mode_set, 15 Nov 2026, re-measured by this test failing at 271 on lane/t533: 270 entries before); 268 -> 270 (T-533 S2: pos.stand_added + pos.discount_preset_set, 15 Nov 2026, re-measured with tsx on lane/t533 over main c7c5275: 268 entries before, 270 after); 266 -> 268 (T-564: store_settlement.wiring_saved + sales_channel.bank_hints_edited, 14 Nov 2026, re-measured on lane/t564 over main 93e638a: 266 entries before); 265 -> 266 (T-576: pos.line_action_unapproved, 13 Nov 2026, re-measured on lane/t575 1f4f047: 265 entries before); 264 -> 265 (T-575: pos.senior_id_repeat, 13 Nov 2026, re-measured on main 23aa479: 264 entries before); 263 -> 264 (T-563: pos_events.carry_over_refused); 262 -> 263 (T-563: pos_events.carried_over, 12 Nov 2026); 260 -> 262 (T-558: pos.sale_payment_variance + pos.sale_payment_shortfall, 11 Nov 2026); 255 -> 260 (T-531: pos.day_closed, pos.day_closed_backlog, pos.v1_bridge_sent, pos.v1_bridge_failed, sales_day.derived_from_z, the day close and its v1 bridge, rebased on main, 11 Nov 2026); 253 -> 255 (T-511 S7a: settlement_day.approved + settlement_day.unbooked, rebased on main, 8 Nov 2026, BOSS approved); 250 -> 253 (T-546: pos.terminal_created, pos.terminal_linked, pos.terminal_printer_set; re-measured after rebase on main, 8 Nov 2026, BOSS approved). T-511 S6c (0244): channel_charge.posted, 249 -> 250; re-measured after rebase on main (0238-0243 present), 8 Nov 2026, BOSS approved. 248 -> 249 (T-511 S6b: platform_sales.corrected; re-measured after rebase on main (0238-0241 present), 7 Nov 2026, BOSS approved); 246 -> 248 (T-525: pos.event_replayed + pos.event_discarded, rebased on main 8f8e514, 7 Nov 2026, BOSS approved); 237 -> 246 (T-524: nine pos.* actions net of reserved T-402 entries it replaces, re-measured after rebase on main (0238+0239 present), 7 Nov 2026, BOSS approved); 236 -> 237 (T-512 / T-511 S5c, 7 Nov 2026, re-measured after rebase on main (T-523 0238 present), BOSS approved: business_rule.changed); 233 -> 236 (T-511 S5b, rebased on 79966e8, 6 Nov 2026, BOSS approved: settlement_day.rejected, settlement_day.reopened, settlement_loan.allocation_overridden); 231 -> 233 (T-519 S1, 6 Nov 2026, BOSS approved after rebase on T-510 S2: staff_deduction_agreement recorded + cancelled); 228 -> 231 (T-510 S2, 5 Nov 2026: menu_daypart.created/edited/retired; 228 entries before); 227 -> 228 (T-511 S4, 5 Nov 2026, BOSS approved after rebase on T-508: settlement_upload.ingested; 227 entries before); 220 -> 227 (T-508 S2a, 4 Nov 2026, BOSS approved: +7 kitchen_station/kitchen_route actions); 218 -> 220 (T-511 S2b, 3 Nov 2026: sales_channel.platform_code_edited + loan.repayment_amount_edited; 218 entries before); 217 -> 218 (two merges each added one audit action); 215 -> 217 (re-measured: 217 entries), T-455 S7a (lobby.claim_open/approve/reject); 212 -> 215, T-455 S6a (lobby.birthday_accept/decline/play); 210 -> 212, T-455 S5 (lobby.pause/lobby.resume); 195 -> 210, T-455 S2 (lobby.park/call/seat/remove) + T-475 S3 (ap_invoice.self_verified) + room for T-398 S5 / T-455 S6-S7; 190 -> 195, T-464: pos_tablet.paired / pos_tablet.unpaired; 170 -> 190, T-436: 11 leave.*/leave_cap/leave_type/sil/leave_document audit actions; 160 -> 170, T-434: staff_photo.*/staff_signature.* audit actions (set/replaced/removed/viewed/view_refused); raise deliberately Before: 484 -> 485 (T-758: loyalty.card_code_issued, merged over main with 484 entries, 25 Dec 2026). 483 -> 484 (T-787: pos.paid_with_pending_orders). 482 -> 483 (T-777: money_account.v1_copied, 24 Dec 2026). 479 -> 482 (T-783: cutover.count_locked + cutover.count_unlocked + stock.count_zeros_saved, 23 Dec 2026). 474 -> 479 (T-779 WO-15: checklist.template_saved, .submitted, .sent_back, .resubmitted, .accepted, 23 Dec 2026). 473 -> 474 (T-775: pos.session_details_set, merged over main with 473, 23 Dec 2026). 472 -> 473 (stock.count_auto_cancelled: the count time-limit sweep, 22 Dec 2026). 471 -> 472 (T-771 A: attendance.config_created, 21 Dec 2026). 468 -> 471 (T-752: ai_knowledge.saved + ai_knowledge.approved + ai_knowledge.retired, merged over main with 468 entries, 21 Dec 2026). 456 -> 459 (T-752: same three, 20 Dec 2026, branch value before merge). 467 -> 468 (T-759: credential.invite_link_made, merged over main with 467 entries, 21 Dec 2026). 456 -> 457 (T-759: credential.invite_link_made, 20 Dec 2026, branch value before merge). 465 -> 467 (T-754: store_scope.granted + store_scope.removed, merged over main with 465 entries, 21 Dec 2026). 456 -> 458 (T-754: store_scope.granted + store_scope.removed, 19 Dec 2026, branch value before merge). 464 -> 465 (T-755 S2: pos_events.offline_actor, merged over main with 464 entries, 20 Dec 2026). 460 -> 464 (T-766 S2: clock_terminal.switched_on + clock_terminal.switched_off + clock_terminal.renamed + clock_terminal.revoked, 20 Dec 2026). 456 -> 460 (T-766 S1: tablet_link.requested + tablet_link.declined + tablet_link.contested + pos_tablet.pos_set, 20 Dec 2026). 453 -> 456 (T-742: pos.approval_requested + pos.approval_approved + pos.approval_declined, 18 Dec 2026). 451 -> 453 (T-741 S3: reason_option.created + reason_option.updated, merged over main with 451 entries, 18 Dec 2026). 450 -> 451 (T-741 S1: lobby.settings_set, 18 Dec 2026). 449 -> 450 (T-701 S3: price_list.default_rule_set, 17 Dec 2026). 446 -> 449 (T-738 S3: diner_bill_request.requested + .cancelled + pos.bill_request_closed, 17 Dec 2026). 445 -> 446 (merge over main: T-735 replay.drift_dismissed + T-734 S5 replay.loyalty_log_archived, 446 entries, 16 Dec 2026). 444 -> 445 (T-734 S5: replay.loyalty_log_archived, 16 Dec 2026). 431 -> 444 (T-734: loyalty.* x12 + loyalty.member_password_changed, merged over main with 431 entries, 16 Dec 2026).  Before: 426 -> 431 (T-732: replay.supplier_invoice_landed + replay.expense_landed + replay.supplier_payment_landed + ap_invoice.verified_by_replay + replay.verify_old_bills_changed, merged over main with 426 entries, 16 Dec 2026).     for (const e of AUDIT_CATALOGUE) {
    for (const e of AUDIT_CATALOGUE) {
      expect(typeof e.action, 'action').toBe('string');
      expect(CATEGORIES, `${e.action} category`).toContain(e.category);
      expect(SENSITIVITIES, `${e.action} sensitivity`).toContain(e.sensitivity);
      expect(['r10y', 'r2y'], `${e.action} retention`).toContain(e.retention);
      // T-412: 'either' (destructive.approved) - a store-scoped record carries its store, an organisation-level one carries none.
      expect(['store', 'org', 'either'], `${e.action} scope`).toContain(e.scope);
      expect(['person', 'system', 'either'], `${e.action} actor`).toContain(e.actor);
      expect(['store', 'admin'], `${e.action} viewers`).toContain(e.viewers);
      expect(e.entity.length, `${e.action} entity`).toBeGreaterThan(0);
      expect(e.owner, `${e.action} owner (task id)`).toMatch(/^T-\d+/);
      expect(typeof e.reserved, `${e.action} reserved`).toBe('boolean');
      expect(Array.isArray(e.clientSources), `${e.action} clientSources`).toBe(true);
    }
  });

  it('one entry per action (no duplicates) and catalogueEntry finds exactly that entry; an unknown action finds nothing', () => {
    const names = AUDIT_CATALOGUE.map((e) => e.action);
    expect(new Set(names).size).toBe(names.length);
    for (const e of AUDIT_CATALOGUE) expect(catalogueEntry(e.action)).toBe(e);
    expect(catalogueEntry('definitely.not_an_action')).toBeUndefined();
    expect(catalogueEntry('')).toBeUndefined();
  });

  it('new actions are dotted <area>.<verb>; only the 48 legacy actions are snake_case without a dot (R2, R1 byte-identical)', () => {
    for (const e of AUDIT_CATALOGUE) {
      if (e.action in LEGACY) continue;
      expect(e.action, `${e.action} must be <area>.<verb>`).toMatch(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/);
    }
  });

  it('Invariant 10/13: all 49 legacy actions are present, NOT reserved (except the split master_data_load and the retired recode_item and set_staff_code), with exactly the labels migration 0197 copied them under', () => {
    for (const [action, label] of Object.entries(LEGACY)) {
      const e = catalogueEntry(action);
      expect(e, `${action} missing from the catalogue`).toBeDefined();
      expect(`${e!.category}/${e!.sensitivity}`, `${action} label`).toBe(label);
      // orchestrator ruling: master_data_load is split into master_data.*_load; the legacy string stays catalogued but reserved
      expect(e!.reserved, `${action} reserved?`).toBe(action === 'master_data_load' || action === 'recode_item' || action === 'set_staff_code'); // T-464: set_staff_code retired (no typed codes)
      expect(e!.clientSources, `${action} is server-only`).toEqual([]);
    }
  });

  it('R4: severityFor maps critical 2, high 4, normal 5, low 6', () => {
    expect([severityFor('critical'), severityFor('high'), severityFor('normal'), severityFor('low')]).toEqual([2, 4, 5, 6]);
  });

  it('Invariant 4 / R7: retentionFor - money+low is r10y, security+low is r2y, any critical is r10y; entries carry the derived value', () => {
    expect(retentionFor('money', 'low')).toBe('r10y');
    expect(retentionFor('order', 'low')).toBe('r10y');
    expect(retentionFor('menu_price', 'low')).toBe('r10y');
    expect(retentionFor('customer', 'low')).toBe('r10y');
    expect(retentionFor('security', 'low')).toBe('r2y');
    expect(retentionFor('data', 'low')).toBe('r2y');
    expect(retentionFor('security', 'critical')).toBe('r10y');
    expect(retentionFor('settings', 'critical')).toBe('r10y');
    expect(retentionFor('security', 'high')).toBe('r10y');
    expect(retentionFor('security', 'normal')).toBe('r10y'); // Q2: no middle class
    for (const c of CATEGORIES) {
      for (const s of SENSITIVITIES) expect(retentionFor(c as never, s as never), `${c}/${s}`).toBe(expectedRetention(c, s));
    }
    for (const e of AUDIT_CATALOGUE) {
      expect(e.retention, `${e.action} retention is derived, never hand-written`).toBe(expectedRetention(e.category, e.sensitivity));
    }
  });

  it('R7 database CHECK shape: no entry could be filed r2y unless it is low and outside money/order/menu_price/customer', () => {
    for (const e of AUDIT_CATALOGUE.filter((x) => x.retention === 'r2y')) {
      expect(e.sensitivity).toBe('low');
      expect(['money', 'order', 'menu_price', 'customer']).not.toContain(e.category);
    }
  });
});

/** Entries the spec names with a fixed label. [action, category, sensitivity, extra]. S2/S3/POS/customer entries ship `reserved` at S1b. */
const SPEC: ReadonlyArray<readonly [string, string, string, Partial<CatalogueEntry>?]> = [
  ['auth.signin_succeeded', 'security', 'low'],
  ['auth.signin_refused', 'security', 'normal'],
  ['auth.pin_signin_succeeded', 'security', 'low'],
  ['auth.pin_paused', 'security', 'high'],
  ['auth.pin_stopped_for_day', 'security', 'critical'],
  ['session.ended', 'security', 'low'],
  ['session.ended_all', 'security', 'high'],
  ['credential.linked', 'security', 'high', { viewers: 'admin' }],
  ['credential.unlinked', 'security', 'high', { viewers: 'admin' }],
  ['credential.pin_set', 'security', 'high'],
  ['credential.pin_set_refused', 'security', 'high', { scope: 'store', viewers: 'admin' }],
  ['role.assigned', 'security', 'high', { viewers: 'admin' }],
  ['capability.granted', 'security', 'high', { viewers: 'admin' }],
  ['manager.elevated', 'security', 'critical', { viewers: 'admin' }],
  ['security.authorize_denied', 'security', 'normal', { viewers: 'admin' }],
  ['security.authorize_denied_summary', 'security', 'normal', { viewers: 'admin' }],
  ['security.event_replay_conflict', 'security', 'high'],
  ['security.event_store_mismatch', 'security', 'high'],
  ['employment.created', 'staff', 'normal'],
  ['employment.ended', 'staff', 'normal'],
  ['employment.positions_set', 'staff', 'normal'],
  ['data.export_downloaded', 'data', 'high', { viewers: 'admin' }],
  ['data.bulk_import_applied', 'data', 'high'],
  ['data.activity_log_exported', 'data', 'high', { viewers: 'admin' }],
  ['expense.drafted', 'money', 'normal'],
  ['expense.submitted', 'money', 'normal'],
  ['expense.approved', 'money', 'normal'],
  ['expense.rejected', 'money', 'normal'],
  ['expense.voided', 'money', 'normal'],
  ['sales_day.submitted', 'money', 'normal'],
  ['sales_day.verified', 'money', 'normal'],
  ['sales_day.reopened', 'money', 'normal'],
  ['remittance.recorded', 'money', 'normal'],
  ['remittance.confirmed', 'money', 'normal'],
  ['cash_request.approved', 'money', 'normal'],
  ['cash_request.rejected', 'money', 'normal'],
  ['ap_invoice.approved', 'money', 'normal'],
  ['ap_payment.recorded', 'money', 'normal'],
  // reserved for POS v2 / customer v2
  ['pos.drawer_opened_no_sale', 'money', 'high'],
  ['pos.tender_changed_after_payment', 'money', 'high'],
  ['pos.session_voided', 'order', 'high'],
  ['pos.item_unvoided', 'order', 'high'],
  ['pos.statutory_discount_voided', 'order', 'high'],
  ['pos.item_marked_free', 'order', 'high'],
  ['pos.price_overridden', 'order', 'high'],
  ['pos.package_qty_overridden', 'order', 'high'],
  ['pos.receipt_edited', 'order', 'high'],
  ['pos.receipt_voided', 'order', 'high'],
  ['pos.receipt_refunded', 'order', 'high'],
  ['pos.receipt_deleted', 'order', 'critical'],
  ['pos.manager_override', 'order', 'high'],
  ['pos.payment_completed', 'order', 'low'],
  ['loyalty.points_transferred', 'customer', 'high'],
  ['loyalty.points_adjusted', 'customer', 'high'],
  ['customer.password_reset_by_manager', 'security', 'high', { scope: 'store', viewers: 'store', actor: 'person' }],
  ['customer.password_reset_refused', 'security', 'high'],
];

/** T-402 S2 + S3: the entries those slices make live. Not here: authorize_denied_summary (S5), expense.submitted/rejected, sales_day.reopened, remittance.confirmed, data.* (reserved, no verb: S3 C4/C5). */
const S2_LIVE: ReadonlySet<string> = new Set([
  'auth.signin_succeeded', 'auth.signin_refused', 'auth.pin_signin_succeeded', 'auth.pin_paused', 'auth.pin_stopped_for_day',
  'session.ended', 'session.ended_all', 'credential.linked', 'credential.unlinked', 'credential.pin_set', 'credential.pin_set_refused',
  'role.assigned', 'capability.granted', 'manager.elevated', 'security.authorize_denied',
  'employment.created', 'employment.ended', 'employment.positions_set',
  // T-402 S3 (C7): the money steps before posting, the two envelope failure events and the cutover trio
  'expense.drafted', 'expense.approved', 'expense.voided', 'sales_day.submitted', 'sales_day.verified', 'remittance.recorded',
  'cash_request.approved', 'cash_request.rejected', 'ap_invoice.approved', 'ap_payment.recorded',
  'security.event_replay_conflict', 'security.event_store_mismatch', 'cutover.purge', 'cutover.opening_entry', 'cutover.step_completed',
]);

describe('T-402 S1b - the entries the spec names are in, graded as written (R3, R4, R13, seed table)', () => {
  for (const [action, category, sensitivity, extra] of SPEC) {
    it(`${action}: ${category}/${sensitivity}${extra ? ' ' + JSON.stringify(extra) : ''}, shipped reserved until its slice/app exists`, () => {
      const e = catalogueEntry(action);
      expect(e, `${action} missing`).toBeDefined();
      expect(e!.category).toBe(category);
      expect(e!.sensitivity).toBe(sensitivity);
      // T-402 S2 flips its 17 entries live (they gain a caller); every other entry stays reserved until its slice/app exists.
      // T-524 (6 Nov 2026) writes pos.session_voided (POS v2 void), so it is live too; every other pos.* entry here stays reserved.
      expect(e!.reserved, `${action} reserved?`).toBe(!(S2_LIVE.has(action) || action === 'pos.session_voided' || action === 'data.export_downloaded')); // T-569: the POS data download writes data.export_downloaded
      for (const [k, v] of Object.entries(extra ?? {})) expect((e as unknown as Record<string, unknown>)[k], `${action}.${k}`).toEqual(v);
    });
  }

  it('orchestrator ruling (S1b audit): set_staff_code is admin-viewed (a manager cannot see staff codes); reopen_pin_sign_in stays store-viewable', () => {
    expect(catalogueEntry('set_staff_code')!.viewers).toBe('admin');
    expect(catalogueEntry('reopen_pin_sign_in')!.viewers).toBe('store');
  });

  it('R13: there is no self-service diner password reset event', () => {
    expect(AUDIT_CATALOGUE.filter((e) => /password_reset/.test(e.action)).map((e) => e.action).sort()).toEqual([
      'customer.password_reset_by_manager',
      'customer.password_reset_refused',
    ]);
  });

  it('Q3/R8: grants, credential changes, denials and cutover are admin-viewed; ordinary legacy changes are store-viewed', () => {
    for (const e of AUDIT_CATALOGUE) {
      if (/^(credential|role|capability|manager|cutover)\./.test(e.action) || /^security\.authorize_denied/.test(e.action)) {
        expect(e.viewers, `${e.action} must be admin-only`).toBe('admin');
      }
    }
    for (const a of ['rename_item', 'create_tender', 'link_store_to_pos', 'set_customer_status']) {
      expect(catalogueEntry(a)!.viewers, a).toBe('store');
    }
  });
});

describe('T-402 S1b - client sources (R2, R10c): what the POS and the customer app may send', () => {
  it('POS may send only pos.* and order-category entries; the customer app only customer.* / loyalty.*; never the server-only families', () => {
    const FORBIDDEN = /^(security|auth|role|capability|credential|manager|cutover|data|session)\./;
    for (const e of AUDIT_CATALOGUE) {
      for (const src of e.clientSources) {
        expect(['pos', 'customer'], `${e.action} source ${src}`).toContain(src);
        expect(FORBIDDEN.test(e.action), `${e.action} is server-only and must list no client source`).toBe(false);
        if (src === 'pos') expect(e.action.startsWith('pos.') || e.category === 'order', `${e.action} pos`).toBe(true);
        if (src === 'customer') expect(/^(customer|loyalty)\./.test(e.action), `${e.action} customer`).toBe(true);
      }
    }
    expect(catalogueEntry('pos.receipt_voided')!.clientSources).toContain('pos');
    expect(catalogueEntry('role.assigned')!.clientSources).toEqual([]);
    expect(catalogueEntry('capability.granted')!.clientSources).toEqual([]);
  });

  it('a system-actor entry can never be sent by a client', () => {
    for (const e of AUDIT_CATALOGUE) {
      if (e.actor === 'system') expect(e.clientSources, `${e.action}: a client cannot send a system entry`).toEqual([]);
    }
  });
});

describe('T-402 S1b - the build guard (Invariant 9)', () => {
  const { actions, dynamic } = writtenActions();
  const written = new Set(actions.keys());

  it('the scan is not vacuous: it sees the live writers (incl. ternary retire/restore, menu audit(), dual_run.compare)', () => {
    expect(written.size).toBeGreaterThanOrEqual(48);
    for (const a of ['retire_item', 'restore_item', 'menu_item_create', 'dual_run.compare', 'master_data.items_load', 'master_data.staff_load', 'menu.option_offer_set', 'reopen_pin_sign_in']) {
      expect(written.has(a), a).toBe(true);
    }
    expect(dynamic, 'no writer passes an action the scan cannot read').toEqual([]);
  });

  it('REAL TREE: the catalogue and the code agree - every written action is catalogued and not reserved; every non-reserved entry has a caller; no reserved entry has one; no duplicates', () => {
    expect(catalogueProblems(AUDIT_CATALOGUE, written)).toEqual([]);
  });

  it('guard detects a duplicate action (mutant: duplicates allowed)', () => {
    const dup = [...AUDIT_CATALOGUE, AUDIT_CATALOGUE[0]!];
    expect(catalogueProblems(dup, written).length).toBeGreaterThan(0);
  });

  it('guard detects a RESERVED entry that has a caller (mutant: reserved unchecked)', () => {
    const reserved = AUDIT_CATALOGUE.find((e) => e.reserved)!;
    expect(reserved).toBeDefined();
    expect(catalogueProblems(AUDIT_CATALOGUE, new Set([...written, reserved.action])).length).toBeGreaterThan(0);
  });

  it('guard detects a NON-reserved entry with no caller (mutant: dead entry tolerated)', () => {
    const live = AUDIT_CATALOGUE.find((e) => !e.reserved)!;
    const without = new Set([...written].filter((a) => a !== live.action));
    expect(catalogueProblems(AUDIT_CATALOGUE, without).length).toBeGreaterThan(0);
  });

  it('guard detects a written action that is not in the catalogue at all (the writer would throw UNKNOWN_AUDIT_ACTION in production)', () => {
    expect(catalogueProblems(AUDIT_CATALOGUE, new Set([...written, 'made.up_action'])).length).toBeGreaterThan(0);
  });

  it('Static callers (R1, R14): every auditLogRepo.append call passes storeId and no longer passes entity or any label', () => {
    const files = [join(ROOT, 'packages'), join(ROOT, 'apps'), join(ROOT, 'scripts')]
      .flatMap((d) => walk(d))
      .filter((f) => !f.endsWith(join('repo', 'audit-log.ts')));
    const bad: string[] = [];
    let calls = 0;
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      let idx = text.indexOf('auditLogRepo.append(');
      while (idx !== -1) {
        let depth = 0;
        let i = text.indexOf('(', idx);
        const start = i;
        for (; i < text.length; i++) {
          if (text[i] === '(') depth++;
          else if (text[i] === ')' && --depth === 0) break;
        }
        const body = text.slice(start, i);
        calls++;
        const where = `${relative(ROOT, f)}@${text.slice(0, idx).split('\n').length}`;
        if (!/\bstoreId\b/.test(body)) bad.push(`${where}: no storeId`);
        if (/^\s*entity:/m.test(body)) bad.push(`${where}: still passes entity (the catalogue owns it)`);
        if (/^\s*(category|sensitivity|severity|retention\w*):/m.test(body)) bad.push(`${where}: passes a label`);
        const acts = [...body.matchAll(/'([a-z][a-z0-9_.]*)'/g)].map((m) => m[1]!).filter((a) => catalogueEntry(a));
        for (const a of acts) {
          if (catalogueEntry(a)!.scope === 'org' && /storeId:\s*(?!null\b)\S[^,\n]*/.test(body)) bad.push(`${where}: ${a} is org-scoped but passes a store`);
        }
        idx = text.indexOf('auditLogRepo.append(', idx + 1);
      }
    }
    expect(calls, 'sanity: the scan found the callers').toBeGreaterThanOrEqual(20);
    expect(bad).toEqual([]);
  });
});

describe('T-402 S3 (C7) - the cutover trio is live, admin-viewed, written by a person or the system', () => {
  for (const a of ['cutover.purge', 'cutover.opening_entry', 'cutover.step_completed']) {
    it(`${a}: live, admin viewers, actor either, data/org-scoped, server-only`, () => {
      const e = catalogueEntry(a)!;
      expect(e.reserved).toBe(false);
      expect(e.viewers).toBe('admin');
      expect(e.actor).toBe('either');
      expect(e.category).toBe('data');
      expect(e.scope).toBe('org');
      expect(e.clientSources).toEqual([]);
    });
  }
  it('S3 leaves the verb-less entries reserved: expense.submitted/rejected, sales_day.reopened, remittance.confirmed, data.bulk_import_applied, data.activity_log_exported', () => {
    for (const a of ['expense.submitted', 'expense.rejected', 'sales_day.reopened', 'remittance.confirmed', 'data.bulk_import_applied', 'data.activity_log_exported']) {
      expect(catalogueEntry(a)!.reserved, a).toBe(true);
    }
  });
});
