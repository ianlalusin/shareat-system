/**
 * T-669 S1 (Ian, 30 Nov 2026: "one Menu group"): the sidebar has ONE Menu group holding Items, Prices & menu hours, Tables and Kitchen stations
 * (S2 added Refill rules). `/menu` moved out of Inventory; nothing else was dropped. Every link must resolve to a page and be gated.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GROUPS } from '../src/components/nav';
import { ROUTE_CAPABILITY } from '../src/lib/route-capability';

const appRoot = path.resolve(__dirname, '../src/app');
const hasPage = (href: string) => existsSync(path.join(appRoot, href.split('?')[0]!, 'page.tsx')) || existsSync(path.join(appRoot, href.split('?')[0]!, 'page.ts'));

describe('T-669 S1 - one Menu group', () => {
  const menu = GROUPS.filter((g) => g.label === 'Menu');
  it('exactly one group is called Menu, and it holds the six screens in order (T-672 S5: Menu hours and Kitchen stations are tabs of /menu) [kills: a second or missing group]', () => {
    expect(menu).toHaveLength(1);
    expect(menu[0]!.links.map((l) => l.label)).toEqual(['Menu', 'Prices', 'Tables', 'Refill rules', 'Requests', 'Vouchers']); // T-729 S3: Vouchers joins the Menu group
  });
  it('/menu is in the Menu group and no longer under Inventory [kills: the old entry left behind]', () => {
    const inv = GROUPS.find((g) => g.label === 'Inventory')!;
    expect(inv.links.some((l) => l.href === '/menu')).toBe(false);
    expect(menu[0]!.links.some((l) => l.href === '/menu')).toBe(true);
  });
  it('every link resolves to a page and has a capability gate [kills: a dead link]', () => {
    for (const l of menu[0]!.links) {
      expect(hasPage(l.href), l.href).toBe(true);
      const key = Object.keys(ROUTE_CAPABILITY).filter((k) => l.href === k || l.href.startsWith(`${k}/`)).sort((a, b) => b.length - a.length)[0];
      expect(key, `${l.href} gate`).toBeDefined();
    }
  });
  it('has an icon the shell knows', async () => {
    const { GROUP_ICONS } = await import('../src/components/shell/icons');
    expect(typeof GROUP_ICONS[menu[0]!.icon]).toBe('function');
  });
});
