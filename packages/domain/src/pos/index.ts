/** T-524 - the POS v2 domain: seating, ordering, kitchen, refills, per-line discounts, voiding and paying with a server recompute. docs/tasks/524-pos-v2-domain.md. */
export { priceSession } from './price';
export type { PriceDiscountInput, PriceLineInput, PriceSnapshot, PricedDiscount, PricedLine, PricedSession } from './price';
export type { PosDeps, PosRules } from './shared';
export { openStand, addLines, confirmHeads, correctHeads, unlockHeads, setHeadsCashier, setSessionDetails, requestRefill, serveLine, serveLeftoverLines, pendingOrdersOf, RECENTLY_SERVED_HOURS, cancelLine, cancelLineRemaining } from './order';
export type { LineInput, OpenStandInput } from './order';
export { requestChange, decideChange, listChangePackages, listPendingChangeRequests, listPendingChangeKinds, previewChange, CHANGE_REASON_LABELS } from './change-requests';
export type { RequestChangeInput, DecideChangeInput, ChangeReasonKey, ChangeKind } from './change-requests';
export { addLineDiscount, removeLineDiscount, applyPresetToAllLines } from './discounts';
export type { AddLineDiscountInput } from './discounts';
export { addCharge, removeCharge } from './charges';
export type { AddChargeInput } from './charges';
export {
  createReservation,
  takeDeposit,
  seatReservation,
  setReservationStatus,
  voidDeposit,
  refundDeposit,
  keepDeposit,
  closeReservation,
  listReservationsForTablet,
  listReservationsForOffice,
  postDepositsForZ,
  depositBlockOf,
  NO_DEPOSITS,
  DEPOSIT_VOID_AFTER_APPLY,
  DEPOSIT_ALREADY_USED,
  DEPOSIT_NOT_SEATED,
  RESERVATION_CLOSE_WITH_MONEY,
} from './reservations';
export type {
  CreateReservationInput,
  TakeDepositInput,
  SeatReservationInput,
  SetReservationStatusInput,
  VoidDepositInput,
  RefundDepositInput,
  KeepDepositInput,
  CloseReservationInput,
  ReservationView,
  DepositBlock,
} from './reservations';
export { receiptPaperOf, receiptPaperForReview, RECEIPT_REVIEW_CAPABILITIES, recordReceiptReprint, maskIdNumber, type ReceiptPaper } from './receipt-paper';
export { voidUnpaidSession, completeSale, currentBusinessDate, getSessionBill, listOpenStands, listRefillableTables, listKitchenQueue, listRecentlyServed, listRefillQueue, listTodaysSalesReceipts, findSalesReceiptByNo } from './sale';
export type { CompleteSaleInput, VoidInput } from './sale';
// T-734 S4 - the till's loyalty button.
export { readLoyaltyBill, findLoyaltyMembers, issueCardCodeAtTill, linkLoyaltyCard, applyLoyaltyCodeToBill, removeLoyaltyRewardFromBill, removeLoyaltyCardFromBill, LOYALTY_EMPTY_BILL } from './loyalty-bill';
export { grantLineApproval, LINE_ACTION_NEEDS_PIN } from './line-approval';
export type { LineApprovalGrant } from './line-approval';
export { checkSeniorIdRepeat } from './senior-repeat';
export type { SeniorIdCheck } from './senior-repeat';
export {
  applyPosEvents,
  applyPosBatch,
  parsePosEvents,
  parsePosBatchPairingId,
  POS_PAIRING_MISMATCH,
  POS_PAIRING_ORIGIN_LIVE,
  POS_PAIRING_NOT_SUCCESSOR,
  POS_PAIRING_MISMATCH_CODE,
  listPosQuarantine,
  replayQuarantinedEvent,
  discardQuarantinedEvent,
  eventFault,
  refusalCode,
  POS_NOT_SWITCHED_ON,
  RETRYABLE_POS_CODES,
  isRetryableRefusal,
  MAX_EVENTS_PER_BATCH,
} from './inbox';
export type { PosEventIn, PosEventResult, PosPairing } from './inbox';
export { receiptIdentityOf } from './receipt-identity';
export type { ReceiptIdentity } from './receipt-identity';
export { buildPosSnapshot, loadPosSnapshot, readPosState, NO_TILL_NUMBER } from './snapshot';
export type { PosPollSignals } from './snapshot';
// `listTerminals` is already the clock terminals' (attendance) in this barrel, so only the list is aliased.
export { listTerminals as listPosTerminals, createTerminal, linkTerminal, setTerminalPrinter } from './terminals';
export { getMaxCashierSessions, setMaxCashierSessions, CASHIER_SESSIONS_MAX } from './cashier-sessions';
export { setUpStoreTablet, renameStoreTablet, previewTabletSetup, pickRegister, tabletAlreadySetUpSentence } from './tablet-setup';
export type { SetUpStoreTabletInput, SetUpStoreTabletResult } from './tablet-setup';
export { createTabletLinkRequest, tabletLinkView, approveTabletLink, declineTabletLink, setTabletPosEnabled, setTabletStockroomEnabled } from './tablet-link';
export type { TabletLinkView, ApproveResult } from './tablet-link';
export type { TerminalList, TillView } from './terminals';
export type { PosSnapshot, PosStateAnswer } from './snapshot';
export {
  readingFor,
  xReading,
  closeDay,
  closeBacklog,
  deriveSalesDayFromZ,
  sendV1Bridge,
  resendV1Bridge,
  listDayCloses,
  NO_SALES_TO_CLOSE,
  CLOSE_RACE,
  MORE_THAN_TWO_DAYS,
  CloseTooManyDaysRefusal,
  mayCloseBacklog,
  DIFFERENT_MANAGER,
} from './day-close';
export type { Reading, TenderLine, CloseDayInput, CloseDayResult, CloseBacklogInput, BacklogClose, DayCloseListItem, V1BridgeWriter, V1BridgeStatus, V1HistoryStatus, CloseApproval } from './day-close';
export { recordConversion, voidConversion, listOpenConversions } from './convert';
export type { ConvertBlock, OpenConversion, RecordConversionInput, VoidConversionInput } from './convert';
export { recordTenderCorrection, CORRECTION_CLOSED } from './tender-correction';
export type { RecordTenderCorrectionInput } from './tender-correction';
export { checkWalletPayment, listWalletPaymentsToCheck, PAYMENT_CHECK_DAYS } from './payment-check';
export type { WalletPaymentToCheck } from './payment-check';
export { recordRefund } from './refund';
export { requestPostSaleApproval, listPendingApprovals, decidePostSaleApproval, getApprovalStatus } from './approval-requests'; // T-742
export type { PendingApproval, PostSaleApprovalKind, RequestPostSaleApprovalInput, RefundApprovalInput, DepositApprovalInput, DecidePostSaleApprovalInput } from './approval-requests';
export { markSoldOut, clearSoldOut, clearSoldOutForRow, soldOutToday, listSoldOutToday, isSoldOut, soldOutSentence } from './sold-out'; // T-654 S2
export type { SoldOutKey, SoldOutLine } from './sold-out';
export type { RecordRefundInput, RecordRefundResult, RefundBlock, RefundSlipData } from './refund';
export { buildV1BridgePayload, v1BridgeDateAllowed } from './v1-bridge-payload';
export { isAfterV1LastDay, v1LastDaySentence } from './v1-last-day';
export type { V1BridgeClose, V1BridgeTender, V1BridgePayload } from './v1-bridge-payload';
export { exportPosData, POS_EXPORT_MAX_DAYS } from './data-export';
export type { PosDataExport } from './data-export';
export { upsertPosStand, addPosStands, retirePosStand, renamePosStand, parseTableNumbers, TABLE_ADD_MAX, upsertPosDiscountPreset, retirePosDiscountPreset, checkPreset, checkChargePreset } from './store-setup';
export { chargeKey, createChargeOption, updateChargeOption, setChargeOptionStatus, setStoreCharge } from './charge-options';
export type { StandOutcome, AddTablesResult, PresetOutcome, PresetInput, CheckedPreset } from './store-setup';
export { standLabel, standShortLabel, standLabelFromShort, TAKE_OUT_LABEL, STAND_NAME_MAX } from './stand-label';
export { pendingOrdersSentence, type PendingOrders } from './rules-leaf';
export {
  DEFAULT_GUEST_COUNT_TARGET_SECONDS,
  DEFAULT_MIN_SAMPLE_SIZE,
  scoreGuestConfirmations,
  scoreKitchenPrep,
  getServiceSpeedReport,
} from './service-speed';
export type {
  GuestConfirmFact,
  GuestConfirmGroupStats,
  GuestConfirmScore,
  KitchenPrepFact,
  KitchenPrepGroupStats,
  KitchenPrepScore,
  ServiceSpeedReport,
} from './service-speed';
