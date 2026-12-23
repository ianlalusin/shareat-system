/** T-524 field rules for the POS v2 floor and till (docs/tasks/524-pos-v2-domain.md). One set per input; the reasons are 3 to 200 characters (R5, R8). */
import { PARTY_SIZE_CEILING } from '../pos/rules-leaf';
import { defineFieldRules } from './check';

export const POS_REASON_RULES = defineFieldRules('pos.reason', {
  reason: { label: 'The reason', kind: 'text', min: 3, max: 200, requires: 'The reason must be 3 to 200 characters.' },
});

/** T-681 H1: why the cashier corrected a counted table's guests (audited): 8 to 200 characters. */
export const POS_HEADS_CORRECTION_RULES = defineFieldRules('pos.heads_correction', {
  reason: { label: 'The reason', kind: 'text', min: 8, max: 200, requires: 'The reason must be 8 to 200 characters.' },
});

/** A line's kitchen note: optional, up to 200 characters (the column's CHECK). */
export const POS_LINE_NOTE_RULES = defineFieldRules('pos.lineNote', {
  note: { label: 'The note', optional: true, kind: 'text', max: 200, requires: 'The note can be up to 200 characters.' },
});

/** A payment reference (a wallet reference number): 4 to 40 characters (the column's CHECK). */
export const POS_PAYMENT_REFERENCE_RULES = defineFieldRules('pos.paymentReference', {
  referenceNo: { label: 'The reference number', kind: 'text', min: 4, max: 40, requires: 'The reference number must be 4 to 40 characters.' },
});

/** T-572: what the POS device log (pos_events) stores in place of a senior or PWD card number or name. Never accepted as either (the rules below), so a log copy can never be booked as a real card. */
export const POS_REDACTED = '[redacted]';

/** The card details of a senior or PWD diner, written only to the statutory register (row 353). */
export const POS_STATUTORY_HOLDER_RULES = defineFieldRules('pos.statutoryHolder', {
  holderName: { label: 'The card holder name', kind: 'text', max: 120, refuses: [POS_REDACTED], requires: 'Enter the name on the senior or PWD card.' },
  idNumber: { label: 'The card number', kind: 'text', max: 60, refuses: [POS_REDACTED], requires: 'Enter the senior or PWD card number.' },
});

/** T-775: the seating details, all optional (the columns' CHECKs hold the same lengths). */
export const POS_SEATING_RULES = defineFieldRules('pos.seating', {
  seatingNote: { label: 'The note', optional: true, kind: 'text', max: 200, requires: 'The note can be up to 200 characters.' },
  customerName: { label: 'The name', optional: true, kind: 'text', max: 60, requires: 'The name can be up to 60 characters.' },
  customerTin: { label: 'The TIN', optional: true, kind: 'text', max: 20, requires: 'The TIN can be up to 20 characters.' },
  customerAddress: { label: 'The address', optional: true, kind: 'text', max: 200, requires: 'The address can be up to 200 characters.' },
});

/** T-628: a table reservation as typed at the till (the columns' CHECKs: name 1-60, phone 3-30 when given, note 1-200 when given). */
export const POS_RESERVATION_RULES = defineFieldRules('pos.reservation', {
  customerName: { label: 'The customer name', kind: 'text', max: 60, requires: 'Enter the customer name (up to 60 characters).' },
  phone: { label: 'The phone number', optional: true, kind: 'text', min: 3, max: 30, requires: 'The phone number must be 3 to 30 characters.' },
  note: { label: 'The note', optional: true, kind: 'text', max: 200, requires: 'The note can be up to 200 characters.' },
});

/** T-644 S1: a walk-in parked on the lobby line (the columns' CHECKs: name 1-40, phone 30 at most, note 60 at most). The party size is its own 1-30 stepper. */
export const POS_LOBBY_WALKIN_RULES = defineFieldRules('pos.lobbyWalkIn', {
  displayName: { label: 'The name', kind: 'text', max: 40, requires: 'Enter the name (up to 40 characters).' },
  phone: { label: 'The phone number', optional: true, kind: 'text', max: 30, requires: 'The phone number can be up to 30 characters.' },
  note: { label: 'The note', optional: true, kind: 'text', max: 60, requires: 'The note can be up to 60 characters.' },
});

/** T-644 S2: the stand label recorded on a seated lobby entry (the diner's phone shows it): a stand number, so a short text. */
export const POS_LOBBY_SEAT_RULES = defineFieldRules('pos.lobbySeat', {
  standLabel: { label: 'The stand', kind: 'text', max: 20, requires: 'Choose a stand (up to 20 characters).' },
});

/** W-08: the diner number a cashier picks for an approved senior or PWD claim: a whole number from 1 to the heads limit. The table's own head count is the tighter ceiling, held by the screen and the claim check. */
export const POS_CLAIM_DINER_RULES = defineFieldRules('pos.claimDiner', {
  dinerNo: {
    label: 'The diner number',
    kind: 'number',
    integer: true,
    min: 1,
    max: PARTY_SIZE_CEILING, // a format constant (the DB ceiling); the live limit is the rule pos.party_size_max, refused by the server
    requires: 'Enter the diner number as a whole number.',
    rangeSays: `The diner number must be a whole number from 1 to ${PARTY_SIZE_CEILING}.`,
  },
});

/** T-655: a table's optional name as typed in the Tables section (the `pos_stands_name_check` CHECK: 1-20 characters when set; blank clears it). */
export const POS_STAND_NAME_RULES = defineFieldRules('pos.standName', {
  name: { label: 'The table name', optional: true, kind: 'text', max: 20, requires: 'The table name can be up to 20 characters.' },
});

/** T-669 S2: a store's three refill timings as typed on /menu/refill-rules (the pos_stores CHECKs: seconds 0-600, minutes 1-120). */
export const POS_REFILL_RULES = defineFieldRules('pos.refillRules', {
  cooldownSeconds: {
    label: 'The wait between refills',
    kind: 'number',
    integer: true,
    min: 0,
    max: 600,
    requires: 'Enter the seconds between refills as a whole number from 0 to 600.',
    rangeSays: 'The wait between refills must be a whole number of seconds from 0 to 600.',
  },
  kitchenMinutes: {
    label: 'The minutes in the kitchen',
    kind: 'number',
    integer: true,
    min: 1,
    max: 120,
    requires: 'Enter the minutes a refill may stay in the kitchen as a whole number from 1 to 120.',
    rangeSays: 'The minutes in the kitchen must be a whole number from 1 to 120.',
  },
  firstServingMinutes: {
    label: 'The minutes for the first serving',
    kind: 'number',
    integer: true,
    min: 1,
    max: 120,
    requires: 'Enter the minutes the first serving may stay pending as a whole number from 1 to 120.',
    rangeSays: 'The minutes for the first serving must be a whole number from 1 to 120.',
  },
});
