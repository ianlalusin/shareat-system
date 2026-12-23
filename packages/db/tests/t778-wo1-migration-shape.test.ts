/**
 * T-778 WO-1 (migration 0360) - static shape & contract guard (runs without Postgres).
 * Verifies migration 0360's ADR-012 §5 lock_timeout, breakpoints, CHECKs, UNIQUEs, RLS,
 * append-only ENABLE ALWAYS trigger, shareat_site grants + RESTRICTIVE policies, view,
 * and Drizzle schema / registry alignment.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  SITE_ORDER_FULFILMENTS,
  SITE_ORDER_PAY_METHODS,
  SITE_ORDER_STATUSES,
  siteOrderEvents,
  siteOrders,
  TABLE_SESSION_PRICE_CHANNELS,
} from '../schema';
import { SITE_ROLE, withSitePrincipal } from '../src';
import { CUTOVER_CLASSIFICATION } from '../src/cutover/classification';
import { RLS_REGISTRY } from '../src/rls/registry';
import { TRIGGER_REGISTRY } from '../src/triggers/registry';

const sqlPath = resolve(__dirname, '../migrations/0360_site_orders.sql');
const migrationSql = readFileSync(sqlPath, 'utf8');

describe('T-778 WO-1 static migration 0360 and schema contract', () => {
  it('exports siteOrders, siteOrderEvents, enums, SITE_ROLE, and withSitePrincipal', () => {
    expect(siteOrders).toBeDefined();
    expect(siteOrderEvents).toBeDefined();
    expect(SITE_ROLE).toBe('shareat_site');
    expect(typeof withSitePrincipal).toBe('function');
    expect(SITE_ORDER_STATUSES).toEqual([
      'placed',
      'awaiting_payment',
      'accepted',
      'ready',
      'out_for_delivery',
      'completed',
      'cancelled',
      'rejected',
      'expired',
    ]);
    expect(SITE_ORDER_FULFILMENTS).toEqual(['pickup', 'delivery']);
    expect(SITE_ORDER_PAY_METHODS).toEqual(['wallet', 'cod']);
    expect(TABLE_SESSION_PRICE_CHANNELS).toEqual(['store', 'online']);
  });

  it('registers both tables in cutover classification (purge), RLS registry (org_column), and trigger registry (always)', () => {
    expect(CUTOVER_CLASSIFICATION.site_orders?.class).toBe('purge');
    expect(CUTOVER_CLASSIFICATION.site_order_events?.class).toBe('purge');
    expect(RLS_REGISTRY.site_orders?.scope).toBe('org_column');
    expect(RLS_REGISTRY.site_order_events?.scope).toBe('org_column');
    expect(TRIGGER_REGISTRY.site_order_events_append_only).toMatchObject({
      table: 'site_order_events',
      mode: 'always',
      kind: 'history_guard',
    });
  });

  it('migration 0360 follows ADR-012 §5: lock_timeout, statement breakpoints, ENABLE+FORCE RLS, ENABLE ALWAYS trigger, and shareat_site NOLOGIN', () => {
    expect(migrationSql).toMatch(/^[\s\S]*SET LOCAL lock_timeout = '5s';/m);
    expect(migrationSql).toContain('--> statement-breakpoint');
    expect(migrationSql).toContain('ALTER TABLE "site_orders" ENABLE ROW LEVEL SECURITY;');
    expect(migrationSql).toContain('ALTER TABLE "site_orders" FORCE ROW LEVEL SECURITY;');
    expect(migrationSql).toContain('ALTER TABLE "site_order_events" ENABLE ROW LEVEL SECURITY;');
    expect(migrationSql).toContain('ALTER TABLE "site_order_events" FORCE ROW LEVEL SECURITY;');
    expect(migrationSql).toContain('ALTER TABLE "site_order_events" ENABLE ALWAYS TRIGGER "site_order_events_append_only";');
    expect(migrationSql).toContain('CREATE ROLE "shareat_site" NOLOGIN;');
    expect(migrationSql).toContain('GRANT "shareat_site" TO "shareat_app" WITH INHERIT FALSE, SET TRUE;');
    expect(migrationSql).toContain('CREATE VIEW "site_unpaid_order_counts" WITH (security_barrier) AS');
    expect(migrationSql).toContain('CREATE POLICY "site_orders_site_read" ON "site_orders" AS RESTRICTIVE FOR SELECT TO "shareat_site"');
    expect(migrationSql).toContain('CREATE POLICY "site_orders_site_insert" ON "site_orders" AS RESTRICTIVE FOR INSERT TO "shareat_site"');
    expect(migrationSql).toContain('CREATE POLICY "site_order_events_site_insert" ON "site_order_events" AS RESTRICTIVE FOR INSERT TO "shareat_site"');
    expect(migrationSql).toContain('CREATE POLICY "brv_site_online_only" ON "business_rule_values" AS RESTRICTIVE FOR SELECT TO "shareat_site"');
    expect(migrationSql).toContain('CONSTRAINT "site_orders_org_checkout_jti_unique" UNIQUE ("org_id","checkout_jti")');
    expect(migrationSql).toContain('CONSTRAINT "site_orders_delivery_address_check"');
    // Never grants UPDATE or DELETE to shareat_site anywhere in 0360.
    expect(migrationSql).not.toMatch(/GRANT\s+[^;]*\b(UPDATE|DELETE|TRUNCATE)\b[^;]*TO\s+"?shareat_site"?/i);
    // Never grants anything on site_orders/site_order_events to shareat_diner or shareat_lobby.
    expect(migrationSql).not.toMatch(/TO\s+"?shareat_(diner|lobby)"?/i);
    // Every _finite_check in 0360 holds ONLY `col > -Infinity AND col < Infinity` (t327 exact shape).
    const finiteLines = [...migrationSql.matchAll(/CONSTRAINT\s+"([^"]+_finite_check)"\s+CHECK\s+\(([^)]+)\)/g)];
    expect(finiteLines.length).toBe(5);
    for (const [, name, body] of finiteLines) {
      expect(body, name).toMatch(/^"[a-z_]+" > '-Infinity'::numeric AND "[a-z_]+" < 'Infinity'::numeric$/);
    }
    // site_order_events.order_id carries only the composite same-store FK (matches session_id; t398-s3).
    expect(migrationSql).toContain('site_order_events_order_same_store_fk');
    expect(migrationSql).not.toContain('site_order_events_order_id_site_orders_id_fk');
    expect(migrationSql).not.toContain('site_order_events_order_same_org_fk');
    // Freezes price_channel in table_sessions_forward_only.
    expect(migrationSql).toContain('NEW.price_channel');
    expect(migrationSql).toContain('OLD.price_channel');
  });
});
