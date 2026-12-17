'use client';

/**
 * T-531 R6 - the Till tab's client half: it hands TillPanel the three online doors (Z, close by day, Resend), the printer and an id maker, and reloads the page's
 * figures after a write. Closing the day is an API call, not an outbox event: it needs the internet and the shell's `online` says whether this tablet has it.
 * Nothing here logs or keeps the manager's PIN: it goes straight into the request body of the one call.
 */
import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import { formatZSlip, type ZSlipView } from '@/lib/pos-print';
import { useDeviceLayout } from '@/lib/pos-print/device-layout';
import { printLines } from '@/lib/pos-print/adapter';
import { usePos } from '../_shell/pos-context';
import type { ConvertRow, ConvertTender } from './ConvertSection';
import { TillPanel, type CloseAnswer, type TillDeps, type TillHistoryRow } from './TillPanel';
import { zSlipView, type ReadingJson } from './slips';
import { statusSentence } from '@/lib/http-failure';

interface Props {
  reading: ReadingJson;
  /** W-05: the server sends each Z as data; the slip lines are laid out here, with this tablet's paper. */
  history: (Omit<TillHistoryRow, 'slip'> & { zView: ZSlipView })[];
  canResend: boolean;
  canCloseBacklog: boolean;
  store: { name: string; vatRegistered: boolean; receiptCopies: number; identity?: unknown; /** T-601 S4 */ mode?: string };
  cashierName: string;
  tillCountsHref: string;
  tenders: ConvertTender[];
  conversions: ConvertRow[];
}

async function post(url: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  // C-12: a 401 / 403 / 413 / 5xx with no `error` of its own says what it was, not the screen's one fallback line.
  const said = !res.ok && typeof json.error !== 'string' ? statusSentence(res.status) : null;
  return { status: res.status, json: said ? { ...json, error: said } : json };
}
const failed = (json: Record<string, unknown>, fallback: string): CloseAnswer => ({ ok: false, error: typeof json.error === 'string' ? json.error : fallback, ...(typeof json.code === 'string' ? { code: json.code } : {}) });

export function TillView({ reading, history, canResend, canCloseBacklog, store, cashierName, tillCountsHref, tenders, conversions }: Props) {
  const router = useRouter();
  const pos = usePos();
  const layout = useDeviceLayout();
  const rows = useMemo(() => history.map(({ zView, ...row }) => ({ ...row, slip: formatZSlip(zView, layout) })), [history, layout]);
  const deps: TillDeps = {
    postClose: async (body) => {
      const { json } = await post('/api/pos/day-close', body);
      if (json.ok !== true) return failed(json, 'The day could not be closed.');
      const r = json as unknown as { dayCloseId: string; zNo: number; businessDate: string; reading: ReadingJson; closedByName: string; approvedByName: string };
      const slip = formatZSlip(zSlipView(r.reading, { storeName: store.name, vatRegistered: store.vatRegistered, printedBy: r.closedByName, identity: store.identity, mode: store.mode }, { zNo: r.zNo, businessDate: r.businessDate, approvedBy: r.approvedByName, reprint: false }), layout);
      router.refresh();
      return { ok: true, dayCloseId: r.dayCloseId, zNo: r.zNo, slip };
    },
    postBacklog: async (body) => {
      const { json } = await post('/api/pos/day-close/backlog', body);
      if (json.ok !== true) return failed(json, 'The days could not be closed.');
      const closes = (json.closes as { dayCloseId: string; zNo: number }[]) ?? [];
      router.refresh();
      // Each earlier day's Z-slip is printed from Recent closes (Reprint): the run writes several Zs, and one sheet cannot show them all.
      return { ok: true, dayCloseId: closes[closes.length - 1]?.dayCloseId, zNo: closes[closes.length - 1]?.zNo ?? 0, slip: [] };
    },
    postResend: async (businessDate) => {
      const { json } = await post('/api/pos/day-close/resend-v1', { businessDate });
      if (json.ok === true) router.refresh();
      return json.ok === true ? { ok: true } : { ok: false, error: typeof json.error === 'string' ? json.error : 'v1 could not be reached. Try again.' };
    },
    postConvert: async (body) => {
      const { json } = await post('/api/pos/conversions', body);
      return json.ok === true ? { ok: true } : { ok: false, error: typeof json.error === 'string' ? json.error : 'The Convert could not be saved.' };
    },
    postVoidConvert: async (conversionId) => {
      const { json } = await post('/api/pos/conversions/void', { conversionId });
      return json.ok === true ? { ok: true } : { ok: false, error: typeof json.error === 'string' ? json.error : 'The Convert could not be voided.' };
    },
    refresh: () => router.refresh(),
    print: (lines, opts) => printLines(lines, opts), // X/Z/Reprint slips: TillPanel asks for 1 copy (cash-control slips, not receipts)
    newId: () => globalThis.crypto.randomUUID(),
  };
  return <TillPanel reading={reading} history={rows} online={pos?.online ?? true} canResend={canResend} canCloseBacklog={canCloseBacklog} layout={layout} store={store} cashierName={cashierName} tillCountsHref={tillCountsHref} tenders={tenders} conversions={conversions} deps={deps} />;
}
