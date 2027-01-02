// @vitest-environment happy-dom
/**
 * T-805 slice 2 - the table's slip with its QR, sent to the tablet app's `printPinSlip`, and the one print queue (a receipt, a kitchen ticket and a table slip
 * each connect and disconnect the one printer, so they must take turns).
 */
import qrcode from 'qrcode-generator';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { printLines, printTableSlip } from '@/lib/pos-print/adapter';
import { PRINT_JOB_LIMIT_MS, installPrinterBridge, printViaPlugin, type SavedPrinter, type ThermalPrinterPlugin } from '@/lib/pos-print/native';
import { qrSizeFor, slipLines, tableSlip, type TableSlipView } from '@/lib/pos-print/table-slip';

const URL_ = 'https://customer.shareat.net/join?t=QX7M2KABCDEFGH';
const view = (over: Partial<TableSlipView> = {}): TableSlipView => ({ code: 'QX7M2K', joinUrl: URL_, tableLabel: 'Stand 4', storeName: 'Sample Store', expiresAt: '2027-01-02T06:30:00.000Z', ...over });
const printed = (text: string) => text.split('\n').map((l) => l.replace(/^\*\*/, ''));

describe('the slip\'s words', () => {
  it('says them above and under the QR, reading the address from the link', () => {
    const s = tableSlip(view())!;
    expect(s.top.split('\n')).toEqual(['Welcome,', '**Stand 4', '', 'ORDER FROM YOUR PHONE', 'Scan the QR code or go to', '**CUSTOMER.SHAREAT.NET', 'and enter this code:']);
    expect(s.bottom.split('\n')).toEqual(['', 'QX7M2K', '', 'Valid until 14:30', '- Sample Store']);
    expect(s.qrData).toBe(URL_);
    expect(tableSlip(view({ joinUrl: 'http://localhost:3001/join?t=X' }))!.top).toContain('**LOCALHOST:3001');
    expect(`${s.top}\n${s.bottom}`).not.toMatch(/PIN|refill/i);
  });

  it('keeps every line within 32 characters, cutting a long table, host or store name [kills: a wrapped line]', () => {
    const s = tableSlip(view({ tableLabel: 'The very long private function room by the window', storeName: 'A store with a very long branch name indeed', joinUrl: 'https://order.a-very-long-restaurant-domain-name.example.com/join?t=X' }))!;
    for (const line of [...printed(s.top), ...printed(s.bottom)]) expect(line.length, line).toBeLessThanOrEqual(32);
    expect(s.top.split('\n')).toHaveLength(7);
  });

  it('a table named like a code gets "Table " in front, or the printer would print it as the big code', () => {
    expect(tableSlip(view({ tableLabel: 'VIP001' }))!.top.split('\n')[1]).toBe('**Table VIP001');
    const big = [...printed(tableSlip(view({ tableLabel: 'VIP001' }))!.top), ...printed(tableSlip(view())!.bottom)].filter((l) => /^[A-Z0-9]{6}$/.test(l.trim()));
    expect(big).toEqual(['QX7M2K']);
  });

  it('with no link there is no QR slip, and the words-only slip stays as it was', () => {
    expect(tableSlip(view({ joinUrl: null }))).toBeNull();
    expect(slipLines(view({ joinUrl: null }), { width: 58, font: 'normal' }).map((l) => l.trim())).toContain('QX7M2K');
  });

  it('the squares are as big as the paper allows, up to 8; a long address gets smaller ones, never cut', () => {
    const modules = tableSlip(view())!.qrModules;
    const qr = qrcode(0, 'M');
    qr.addData(URL_);
    qr.make();
    expect(modules).toBe(qr.getModuleCount());
    expect(modules).toBe(33);
    expect(qrSizeFor(33, 58)).toBe(8); // (33 + 8) x 8 = 328, inside 384
    expect(qrSizeFor(33, 80)).toBe(8);
    const long = tableSlip(view({ joinUrl: `https://${'x'.repeat(150)}.example.com/join?t=QX7M2KABCDEFGH` }))!;
    expect(long.qrData).toContain('QX7M2KABCDEFGH');
    const size = qrSizeFor(long.qrModules, 58);
    expect(size).toBeLessThan(8);
    expect((long.qrModules + 8) * size).toBeLessThanOrEqual(384);
    expect((long.qrModules + 8) * (size + 1)).toBeGreaterThan(384);
  });
});

const SAVED: SavedPrinter = { address: 'AA:BB', name: 'Printer', widthMm: 58, font: 'normal' };
const w = window as unknown as { Capacitor?: unknown; ShareatPrinter?: unknown };

function fake() {
  const order: string[] = [];
  const slow = () => new Promise<void>((r) => setTimeout(r, 5));
  const plugin = {
    listBluetoothPrinters: vi.fn(async () => ({ devices: [] })),
    connectBluetoothPrinter: vi.fn<ThermalPrinterPlugin['connectBluetoothPrinter']>(async () => void order.push('connect')),
    disconnectBluetoothPrinter: vi.fn(async () => void order.push('disconnect')),
    printReceipt: vi.fn<ThermalPrinterPlugin['printReceipt']>(async () => {
      await slow();
      order.push('receipt');
    }),
    printPinSlip: vi.fn<ThermalPrinterPlugin['printPinSlip']>(async () => {
      await slow();
      order.push('slip');
    }),
  };
  w.Capacitor = { Plugins: { ThermalPrinter: plugin } };
  return { plugin, order };
}

afterEach(() => {
  delete w.Capacitor;
  delete w.ShareatPrinter;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('the native path', () => {
  it('sends the plugin exactly this, connecting and disconnecting once', async () => {
    for (const widthMm of [58, 80] as const) {
      const { plugin, order } = fake();
      delete w.ShareatPrinter;
      installPrinterBridge(async () => ({ ...SAVED, widthMm }));
      expect(await printTableSlip(view(), { width: widthMm, font: 'normal' })).toBe('printed');
      const slip = tableSlip(view())!;
      expect(plugin.printPinSlip).toHaveBeenCalledWith({ top: slip.top, bottom: slip.bottom, qrData: URL_, qrMode: 'native', qrSize: 8, qrModules: 33, qrImageBase64: '', paperWidthMm: widthMm, encoding: 'CP437' });
      expect(order).toEqual(['connect', 'slip', 'disconnect']);
      expect(plugin.printReceipt).not.toHaveBeenCalled();
    }
  });

  it('with no link it prints the words-only slip as text', async () => {
    const { plugin } = fake();
    installPrinterBridge(async () => SAVED);
    expect(await printTableSlip(view({ joinUrl: null }), { width: 58, font: 'normal' })).toBe('printed');
    expect(plugin.printPinSlip).not.toHaveBeenCalled();
    expect(plugin.printReceipt.mock.calls[0]![0].text).toContain('QX7M2K');
  });

  it('two jobs asked for at once run one after the other [kills: one job disconnecting the other]', async () => {
    const { order } = fake();
    installPrinterBridge(async () => SAVED);
    await Promise.all([printLines(['A'], { copies: 1 }), printTableSlip(view(), { width: 58, font: 'normal' })]);
    expect(order).toEqual(['connect', 'receipt', 'disconnect', 'connect', 'slip', 'disconnect']);
  });

  it('a job that fails does not stop the next, and each caller gets its own result', async () => {
    const { plugin, order } = fake();
    plugin.printReceipt.mockRejectedValueOnce(new Error('Paper out'));
    const first = printViaPlugin(plugin, SAVED, ['A'], 1);
    const second = printViaPlugin(plugin, SAVED, ['B'], 1);
    await expect(first).rejects.toThrow('Paper out');
    await expect(second).resolves.toBeUndefined();
    expect(order).toEqual(['connect', 'disconnect', 'connect', 'receipt', 'disconnect']);
  });

  it('a job that never answers is given up, and the next one prints [kills: a frozen printer holding every later receipt]', async () => {
    vi.useFakeTimers();
    try {
      const { plugin, order } = fake();
      let wake: () => void = () => undefined;
      plugin.connectBluetoothPrinter.mockImplementationOnce(() => new Promise<void>((r) => void (wake = () => r())));
      const frozen = printViaPlugin(plugin, SAVED, ['A'], 1);
      const gaveUp = expect(frozen).rejects.toThrow('did not answer');
      const next = printViaPlugin(plugin, SAVED, ['B'], 1);
      await vi.advanceTimersByTimeAsync(PRINT_JOB_LIMIT_MS);
      await gaveUp;
      await vi.advanceTimersByTimeAsync(10);
      await next;
      expect(order).toEqual(['connect', 'receipt', 'disconnect']);
      wake(); // the frozen printer answers at last: nothing prints late, and no other job is cut off
      await vi.advanceTimersByTimeAsync(10);
      expect(order).toEqual(['connect', 'receipt', 'disconnect']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a slip with no printer chosen is "failed" and connects to nothing', async () => {
    const { plugin } = fake();
    installPrinterBridge(async () => null);
    expect(await printTableSlip(view(), { width: 58, font: 'normal' })).toBe('failed');
    expect(plugin.connectBluetoothPrinter).not.toHaveBeenCalled();
  });

  it('in a browser it is the print dialog with the words', async () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    window.print = print;
    expect(await printTableSlip(view(), { width: 58, font: 'normal' })).toBe('fallback');
    expect(document.body.textContent).toContain('QX7M2K');
  });
});
