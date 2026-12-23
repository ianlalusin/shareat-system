/**
 * T-779 / WO-15 (migration 0361) - pure unit & static contract tests for shift checklists (runs without Postgres).
 * Verifies Manila calendar-day window rules, migration 0361 ADR-012 §5 / DB-RULES compliance,
 * cutover classification, RLS registry, trigger registry, FILE_REFERENCES, business rule,
 * capabilities, and canonical position defaults.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CAPABILITIES, CAPABILITY_MATRIX, CAPABILITY_SCOPE } from '@shareat/auth';
import {
  CHECKLIST_REPORT_STATUSES,
  CHECKLIST_SHIFTS,
  FILE_PURPOSES,
  filesRepo,
} from '@shareat/db';
import { CUTOVER_CLASSIFICATION } from '../../../db/src/cutover/classification';
import { RLS_REGISTRY } from '../../../db/src/rls/registry';
import { TRIGGER_REGISTRY } from '../../../db/src/triggers/registry';
import { CANONICAL_POSITION_DEFAULTS, checkChecklistDateWindow, RULE_REGISTRY } from '../../src';

const migrationSql = readFileSync(
  resolve(__dirname, '../../../db/migrations/0361_checklists.sql'),
  'utf8',
);

describe('T-779 WO-15 — Manila calendar-day window rule', () => {
  // 2026-12-23T05:59:00+08:00 (Manila)
  const at0559 = new Date('2026-12-22T21:59:00.000Z');
  // 2026-12-23T06:00:00+08:00 (Manila)
  const at0600 = new Date('2026-12-22T22:00:00.000Z');
  // 2026-12-23T07:30:00+08:00 (Manila)
  const at0730 = new Date('2026-12-22T23:30:00.000Z');

  it('allows today at any hour in Manila', () => {
    expect(checkChecklistDateWindow('2026-12-23', at0559, 6)).toMatchObject({ ok: true, businessDate: '2026-12-23' });
    expect(checkChecklistDateWindow('2026-12-23', at0600, 6)).toMatchObject({ ok: true, businessDate: '2026-12-23' });
    expect(checkChecklistDateWindow('2026-12-23', at0730, 6)).toMatchObject({ ok: true, businessDate: '2026-12-23' });
  });

  it('allows yesterday strictly before the configured cutoff hour and refuses at or after it', () => {
    expect(checkChecklistDateWindow('2026-12-22', at0559, 6)).toMatchObject({ ok: true, businessDate: '2026-12-22' });
    expect(checkChecklistDateWindow('2026-12-22', at0600, 6)).toMatchObject({ ok: false, reason: 'too_late' });
    // Moving the screen rule to 8 opens yesterday until 08:00 Manila.
    expect(checkChecklistDateWindow('2026-12-22', at0730, 8)).toMatchObject({ ok: true, businessDate: '2026-12-22' });
  });

  it('refuses two days ago, future dates, and malformed dates', () => {
    expect(checkChecklistDateWindow('2026-12-21', at0559, 6)).toMatchObject({ ok: false, reason: 'too_late' });
    expect(checkChecklistDateWindow('2026-12-24', at0559, 6)).toMatchObject({ ok: false, reason: 'future' });
    expect(checkChecklistDateWindow('2026-02-30', at0559, 6)).toMatchObject({ ok: false, reason: 'invalid_date' });
  });
});

describe('T-779 WO-15 — registries, rights, photo purpose, business rule, and migration 0361 shape', () => {
  it('registers cutover classification (templates keep, reports purge), RLS (org_column), triggers (ALWAYS), and FILE_REFERENCES', () => {
    expect(CHECKLIST_SHIFTS).toEqual(['opening', 'mid', 'closing']);
    expect(CHECKLIST_REPORT_STATUSES).toEqual(['submitted', 'sent_back', 'accepted']);

    expect(CUTOVER_CLASSIFICATION.checklist_templates?.class).toBe('keep');
    expect(CUTOVER_CLASSIFICATION.checklist_template_items?.class).toBe('keep');
    expect(CUTOVER_CLASSIFICATION.checklist_reports?.class).toBe('purge');
    expect(CUTOVER_CLASSIFICATION.checklist_report_items?.class).toBe('purge');

    for (const t of ['checklist_templates', 'checklist_template_items', 'checklist_reports', 'checklist_report_items']) {
      expect(RLS_REGISTRY[t]?.scope, t).toBe('org_column');
    }

    expect(TRIGGER_REGISTRY.checklist_reports_guard).toMatchObject({
      table: 'checklist_reports',
      mode: 'always',
      kind: 'history_guard',
    });
    expect(TRIGGER_REGISTRY.checklist_report_items_guard).toMatchObject({
      table: 'checklist_report_items',
      mode: 'always',
      kind: 'history_guard',
    });

    expect(FILE_PURPOSES).toContain('checklist_photo');
    expect(filesRepo.FILE_REFERENCES).toContainEqual(
      expect.objectContaining({
        table: 'checklist_report_items',
        column: 'file_id',
        allowedPurposes: ['checklist_photo'],
      }),
    );
  });

  it('adds the three rights, gives submit_checklist to every canonical position, and defines the cutoff business rule', () => {
    for (const cap of ['submit_checklist', 'review_checklist', 'manage_checklists'] as const) {
      expect(CAPABILITIES).toContain(cap);
      expect(CAPABILITY_SCOPE[cap]).toBe('store');
      expect(CAPABILITY_MATRIX[cap]).toEqual({ super_admin: true, admin: true, manager: true, staff: false });
    }
    for (const [pos, caps] of Object.entries(CANONICAL_POSITION_DEFAULTS)) {
      expect(caps, `${pos} gets submit_checklist by default`).toContain('submit_checklist');
    }
    expect(RULE_REGISTRY['checklists.yesterday_cutoff_hour']).toMatchObject({
      unit: 'hour',
      default: '6',
      min: '0',
      max: '23',
      namespace: 'checklists',
    });
  });

  it('migration 0361 follows ADR-012 §5 and DB-RULES: lock_timeout, ENABLE+FORCE RLS, composite store FKs, ENABLE ALWAYS triggers, no DELETE grants, checklist_photo CHECK, B0361 backfill', () => {
    expect(migrationSql).toMatch(/^SET LOCAL lock_timeout = '5s';/m);
    expect(migrationSql).toContain('--> statement-breakpoint');
    expect(migrationSql.includes('\r')).toBe(false);

    for (const t of ['checklist_templates', 'checklist_template_items', 'checklist_reports', 'checklist_report_items']) {
      expect(migrationSql).toContain(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
      expect(migrationSql).toContain(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`);
    }
    expect(migrationSql).not.toMatch(/GRANT\s+[^;]*\bDELETE\b[^;]*TO\s+"?shareat_app"?/i);
    expect(migrationSql).toContain('CONSTRAINT "checklist_reports_template_date_unique" UNIQUE ("template_id","business_date")');
    expect(migrationSql).toContain('ENABLE ALWAYS TRIGGER "checklist_reports_guard"');
    expect(migrationSql).toContain('ENABLE ALWAYS TRIGGER "checklist_report_items_guard"');
    expect(migrationSql).toContain("'checklist_photo'");
    expect(migrationSql).toContain("'submit_checklist', 'review_checklist', 'manage_checklists'");
    expect(migrationSql).toContain('checklist_template_items_template_same_store_fk');
    expect(migrationSql).toContain('checklist_reports_template_same_store_fk');
    expect(migrationSql).toContain('checklist_report_items_report_same_store_fk');
    expect(migrationSql).toContain('checklist_report_items_template_item_same_store_fk');
  });
});
