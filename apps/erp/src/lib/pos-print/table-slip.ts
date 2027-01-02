/**
 * T-721 / T-805 - the table's slip. With a join link: the words above and under the QR for the tablet app's `printPinSlip` (`**` starts a bold line, and a line of
 * exactly 6 capitals or digits prints big, which is the code). With none, or in a browser: plain text lines. Pure.
 */
import qrcode from 'qrcode-generator';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { center, columnsFor, rule } from './layout';
import type { PrintLayout } from './types';

export interface TableSlipView {
  code: string;
  joinUrl: string | null;
  tableLabel: string;
  storeName: string;
  /** ISO text. */
  expiresAt: string;
}

export interface TableSlip {
  top: string;
  bottom: string;
  qrData: string;
  /** Squares along one side, so the printer can centre the QR. */
  qrModules: number;
}

/** The narrowest paper's line (58 mm, normal font): one slip for both widths. */
const LINE = 32;
const MAX_QR_DOTS = 8;
/** The white border, in squares, that a scanner needs on both sides together. */
const QUIET = 8;

export const expiryText = (iso: string): string => formatBusinessDateTime(new Date(iso), { hour: '2-digit', minute: '2-digit', hour12: false });

/** The largest dot size per square, up to 8, at which the QR and its border still fit the paper. */
export const qrSizeFor = (modules: number, widthMm: 58 | 80): number => Math.max(1, Math.min(MAX_QR_DOTS, Math.floor((widthMm === 58 ? 384 : 576) / (modules + QUIET))));

const cut = (text: string): string => text.slice(0, LINE);

export function tableSlip(v: TableSlipView): TableSlip | null {
  if (!v.joinUrl) return null;
  const qr = qrcode(0, 'M');
  qr.addData(v.joinUrl);
  qr.make();
  const label = /^[A-Z0-9]{6}$/.test(v.tableLabel.trim()) ? `Table ${v.tableLabel}` : v.tableLabel;
  const host = new URL(v.joinUrl).host.toUpperCase();
  return {
    top: ['Welcome,', `**${cut(label)}`, '', 'ORDER FROM YOUR PHONE', 'Scan the QR code or go to', `**${cut(host)}`, 'and enter this code:'].join('\n'),
    bottom: ['', v.code, '', `Valid until ${expiryText(v.expiresAt)}`, cut(`- ${v.storeName}`)].join('\n'),
    qrData: v.joinUrl,
    qrModules: qr.getModuleCount(),
  };
}

/** The slip as text only: store, table, the code, how to use it, when it ends. */
export function slipLines(v: TableSlipView, layout: PrintLayout): string[] {
  const cols = columnsFor(layout);
  return [center(v.storeName, cols), center(v.tableLabel, cols), rule(cols), center('ORDER FROM YOUR PHONE', cols), '', center(v.code, cols), '', center(`Valid until ${expiryText(v.expiresAt)}`, cols), rule(cols)];
}
