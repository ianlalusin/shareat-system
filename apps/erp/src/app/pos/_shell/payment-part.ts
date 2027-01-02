/**
 * T-528 R1 / T-546 R3 - what the Payment screen needs from the cached snapshot, read defensively. Pure: no React, no storage.
 * Null when the cached snapshot is older than the fields Pay needs (the tablet must go online once): the Orders tab then shows its
 * "has not loaded its price list yet" banner and Pay stays blocked. T-546 adds the till's receipt printer settings to that list.
 */
export interface SnapshotPaymentPart {
  store: { storeId: string; /** T-601 S5: the store code of the receipt number; absent in a snapshot cached before it existed. */ code?: string; name: string; terminalNo: number; vatRegistered: boolean; receiptCopies: number; /** T-671 S3: print at payment; absent in a snapshot cached before it existed (= off, like v1). */ autoPrintReceipt?: boolean; /** T-805: absent in a snapshot cached before it existed (= on). */ autoPrintTableCode?: boolean; /** T-585: the issuer identity; absent in a snapshot cached before it existed (the receipt then prints the store name only). */ identity?: unknown; /** T-601 S4: the POS mode of the store at the last fetch; `test` puts TEST - NOT A SALE on the receipt. */ mode?: string };
  tenders: { id: string; name: string; kind: string }[];
  discountPresets: { id: string; name: string; valueType: string; value: string }[];
  /** T-627: the store's charges; empty in a snapshot cached before they existed (the till then offers a custom charge only). */
  chargePresets: { id: string; name: string; amount: string; perUnit: boolean; /** T-776: set on a percent charge. */ percent?: string; /** T-727: the org's griller charge (present, true, on that one only). */ isGriller?: true }[];
  rules: { vatPercentBasisPoints: number; scPwdPercentBasisPoints: number };
  staff: { personId: string; displayName: string }[];
}

export function paymentPartOf(b: Record<string, unknown>): SnapshotPaymentPart | null {
  const store = b.store as Partial<SnapshotPaymentPart['store']> | undefined;
  const rules = b.rules as Partial<SnapshotPaymentPart['rules']> | undefined;
  if (!store || typeof store.terminalNo !== 'number' || typeof store.vatRegistered !== 'boolean' || typeof store.name !== 'string') return null;
  // The closed list of the server (T-546): copies a whole 1 to 3. Anything else is a snapshot this build cannot print from.
  if (typeof store.receiptCopies !== 'number' || !Number.isInteger(store.receiptCopies) || store.receiptCopies < 1 || store.receiptCopies > 3) return null;
  if (!rules || typeof rules.vatPercentBasisPoints !== 'number' || typeof rules.scPwdPercentBasisPoints !== 'number') return null;
  if (!Array.isArray(b.tenders) || !Array.isArray(b.discountPresets)) return null;
  return {
    store: {
      storeId: String(store.storeId ?? ''),
      code: typeof store.code === 'string' && store.code !== '' ? store.code : undefined,
      name: store.name,
      terminalNo: store.terminalNo,
      vatRegistered: store.vatRegistered,
      receiptCopies: store.receiptCopies,
      autoPrintReceipt: (store as { autoPrintReceipt?: unknown }).autoPrintReceipt === true,
      autoPrintTableCode: (store as { autoPrintTableCode?: unknown }).autoPrintTableCode !== false,
      identity: (store as { identity?: unknown }).identity,
      mode: typeof store.mode === 'string' ? store.mode : undefined,
    },
    tenders: b.tenders as SnapshotPaymentPart['tenders'],
    discountPresets: b.discountPresets as SnapshotPaymentPart['discountPresets'],
    chargePresets: Array.isArray(b.chargePresets) ? (b.chargePresets as SnapshotPaymentPart['chargePresets']) : [],
    rules: { vatPercentBasisPoints: rules.vatPercentBasisPoints, scPwdPercentBasisPoints: rules.scPwdPercentBasisPoints },
    staff: Array.isArray(b.staff) ? (b.staff as SnapshotPaymentPart['staff']) : [],
  };
}
