// Hidden admin page for the AI chat agent: sign in (Firebase Auth, allow-listed by
// Firestore rules), review the answers staff gave that the assistant may learn
// from, edit the AI settings (including the kill switch) and read the latest log.
//
// Everything that comes out of Firestore (questions, answers, log text) is
// untrusted customer or staff text: it is only ever put on the page with
// textContent (no HTML string building anywhere in this file).
//
// The pure helpers at the top are unit-tested (tests/admin-ai.client.test.mjs);
// importing this module has no side effects unless the page markup is present.

import { getFirebaseApp } from "../lib/firebase-client";
import { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged } from "firebase/auth";
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  runTransaction,
  query,
  where,
  orderBy,
  limit,
} from "firebase/firestore";

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

// ---- Figure detection ------------------------------------------------------
// KEEP IN SYNC with functions/ai/policy.js (the "No invented numbers" check:
// MONEY_RE ... TIME_24H_RE and extractAmounts). That file is CommonJS server code
// the browser cannot import, so the patterns are copied here. The page must flag
// AT LEAST everything the server treats as a figure, so a number that would make
// the AI hand a customer's question to staff is also one an admin has to tick.
// tests/admin-ai.client.test.mjs loads policy.js and fails if this drifts.

const MONEY_RE = /(?:₱|\bphp\b|(?<![A-Za-z0-9])p)\s*(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s*(?:pesos?\b|php\b|₱)/gi;
const TIME_RE = /\b(\d{1,2})(?::([0-5]\d))?\s*([ap])\.?\s?m\b/gi;
const TIME_MN_NN_RE = /\b(\d{1,2})(?::([0-5]\d))?\s*(mn|nn|midnight|noon)\b|\b(midnight|noon)\b/gi;
const TIME_SUFFIX = "(?:[ap]\\.?\\s?m\\b|mn\\b|nn\\b|midnight\\b|noon\\b)";
const TIME_RANGE_RE = new RegExp(
  `\\b(\\d{1,2})(?::([0-5]\\d))?\\s*(?:-|–|—|to|hanggang|until)\\s*(\\d{1,2})(?::[0-5]\\d)?\\s*${TIME_SUFFIX}`,
  "gi",
);
const BARE_MONEY_MIN = 10;
const TIME_AFTER_HOURS_WORD_RE = new RegExp(
  "\\b(?:open|opens|opened|opening|close|closes|closing|until|till|til|hanggang|sarado|magsasara|magbubukas|last\\s+order|last\\s+call)\\s+" +
    `(?:(?:at|ng|po|na|kami|tayo|sila|by|ay|is)\\s+){0,4}(\\d{1,2}):([0-5]\\d)\\b(?!\\s*${TIME_SUFFIX})`,
  "gi",
);
const PER_UNIT = "(?:ulo|tao|isa|head|pax|person)";
const BARE_MONEY_AFTER_RE = new RegExp(
  `(?<![\\d.,])(\\d[\\d,]*(?:\\.\\d+)?)\\s*(?:per\\s+${PER_UNIT}|\\/\\s*${PER_UNIT}|each|a\\s+head|piso|(?:kada|bawat)\\s+${PER_UNIT})\\b`,
  "gi",
);
const BARE_MONEY_BEFORE_RE = new RegExp(
  `\\b(?:kada|bawat)\\s+${PER_UNIT}\\s*(?:ay\\s+|is\\s+|:\\s*)?(?:₱|php\\s*)?(\\d[\\d,]*(?:\\.\\d+)?)`,
  "gi",
);
const PHONE_RE = /(?:\+?63[\s-]*|\b0)9\d{2}[\s-]*\d{3}[\s-]*\d{4}\b|\(?\b0\d{1,3}\)?[\s-]*\d{3}[\s-]*\d{4}\b|\b\d{3}-\d{4}\b/g;
const TIME_24H_RE = new RegExp(
  `\\b([01]?\\d|2[0-3]):([0-5]\\d)\\b(?!\\s*(?:${TIME_SUFFIX}|(?:-|–|—|to|hanggang|until)\\s*\\d{1,2}(?::[0-5]\\d)?\\s*${TIME_SUFFIX}))`,
  "gi",
);
const PERCENT_RE = /(?<![\d.,])(\d{1,3}(?:\.\d+)?)\s*(?:%|percent\b|porsyento\b|porsiyento\b)/gi;
// Extra to the server: any H:MM clock time with no am/pm ("10:30"), which the
// server leaves alone as it may be a duration; a person approving should still tick it.
const ANY_CLOCK_RE = /(?<![\d:.])(?:[01]?\d|2[0-3]):[0-5]\d(?![\d:])/g;

const HALF_DAY = 12 * 60;

interface Hit {
  key: string;
  text: string;
  index: number;
  end: number;
}

/** Everything policy.js extractAmounts would key, with where it sits in the text. */
function figureHits(text: string): Hit[] {
  const hits: Hit[] = [];
  const add = (key: string, m: RegExpMatchArray, shown: string, spanLen = m[0].length, offset = 0) => {
    const index = (m.index ?? 0) + offset;
    hits.push({ key, text: shown, index, end: index + spanLen });
  };

  for (const m of text.matchAll(MONEY_RE)) {
    const num = parseFloat((m[1] || m[2]).replace(/,/g, ""));
    if (!Number.isFinite(num)) continue;
    add(`money:${num}`, m, m[0].replace(/[,\s]+$/, "").trim());
  }
  for (const re of [BARE_MONEY_AFTER_RE, BARE_MONEY_BEFORE_RE]) {
    for (const m of text.matchAll(re)) {
      const num = parseFloat(m[1].replace(/,/g, ""));
      if (!Number.isFinite(num) || num < BARE_MONEY_MIN) continue;
      add(`money:${num}`, m, m[0].trim());
    }
  }
  for (const m of text.matchAll(PERCENT_RE)) {
    add(`percent:${parseFloat(m[1])}`, m, m[0].trim());
  }
  for (const m of text.matchAll(PHONE_RE)) {
    let d = m[0].replace(/\D/g, "");
    if (d.length === 12 && d.startsWith("63")) d = d.slice(2);
    if (d.startsWith("0")) d = d.slice(1);
    add(`phone:${d}`, m, m[0].trim());
  }
  for (const m of text.matchAll(TIME_MN_NN_RE)) {
    if (m[1] && parseInt(m[1], 10) !== 12) continue;
    const word = (m[3] || m[4]).toLowerCase();
    const base = word === "mn" || word === "midnight" ? 0 : HALF_DAY;
    add(`time:${base + parseInt(m[2] || "0", 10)}`, m, m[0].trim());
  }
  for (const m of text.matchAll(TIME_AFTER_HOURS_WORD_RE)) {
    const hour = parseInt(m[1], 10);
    if (hour < 1 || hour > 12 || (m[1].length === 2 && m[1][0] === "0")) continue;
    // the time is the tail of the match ("close at 11:30" -> "11:30")
    const shown = `${m[1]}:${m[2]}`;
    add(`time12:${(hour % 12) * 60 + parseInt(m[2], 10)}`, m, shown, shown.length, m[0].length - shown.length);
  }
  for (const m of text.matchAll(TIME_24H_RE)) {
    const h24 = parseInt(m[1], 10);
    if (!(h24 >= 13 || (m[1].length === 2 && m[1][0] === "0"))) continue;
    add(`time:${h24 * 60 + parseInt(m[2], 10)}`, m, m[0].trim());
  }
  for (const m of text.matchAll(TIME_RE)) {
    const hour = parseInt(m[1], 10);
    if (hour < 1 || hour > 12) continue;
    const pm = m[3].toLowerCase() === "p";
    add(`time:${((hour % 12) + (pm ? 12 : 0)) * 60 + parseInt(m[2] || "0", 10)}`, m, m[0].trim());
  }
  // The start of a range ("9" in "9-10 PM") has no am/pm of its own; its own chip, the end gets one from TIME_RE.
  for (const m of text.matchAll(TIME_RANGE_RE)) {
    const hour = parseInt(m[1], 10);
    if (hour < 1 || hour > 12) continue;
    const shown = m[1] + (m[2] ? `:${m[2]}` : "");
    add(`time12:${(hour % 12) * 60 + parseInt(m[2] || "0", 10)}`, m, shown, shown.length);
  }
  return hits;
}

/**
 * Prices, clock times and phone numbers in a proposed answer: the facts that go
 * stale or are easy to get wrong. A superset of what the server's number check
 * (policy.js amountsOutsideSources) flags; the chip text is the span as written.
 * Distinct, in order of appearance.
 */
export function flagFigures(answer: string): string[] {
  if (typeof answer !== "string" || !answer) return [];

  // One chip per figure, as the server counts them (same key = same figure).
  const byKey = new Map<string, Hit>();
  for (const h of figureHits(answer).sort((a, b) => a.index - b.index)) {
    if (!byKey.has(h.key)) byKey.set(h.key, h);
  }
  const kept = [...byKey.values()];

  for (const m of answer.matchAll(ANY_CLOCK_RE)) {
    const index = m.index ?? 0;
    const end = index + m[0].length;
    if (!kept.some((k) => index < k.end && end > k.index)) kept.push({ key: `clock:${m[0]}`, text: m[0], index, end });
  }

  const out: string[] = [];
  for (const k of kept.sort((a, b) => a.index - b.index)) {
    if (k.text && !out.includes(k.text)) out.push(k.text);
  }
  return out;
}

// ---- Internal-content detection ---------------------------------------------
// KEEP IN SYNC with functions/ai/policy.js INTERNAL_TERMS / EMAIL_RE (the
// server's internalLeak guard on model answers). The page must flag AT LEAST
// everything the server would block, so an approved answer the AI later repeats
// can never trip that guard unseen. tests/admin-ai.client.test.mjs loads
// policy.js and fails if this drifts. Extra to the server: phone numbers.

const INTERNAL_TERMS: RegExp[] = [
  /\bPOS\b/gi,
  /\bERP\b/gi,
  /\bP\.?\s?O\.?\s?S\b/g,
  /\bE\.?\s?R\.?\s?P\b/g,
  /\bpoint[\s-]of[\s-]sale\b/gi,
  /\bfirestore\b/gi,
  /\bfirebase\b/gi,
  /\bcloud[\s-]*functions?\b/gi,
  /\bapi[\s-]?keys?\b/gi,
  /\bhub\s+(?:db|store|database)\b/gi,
  /\bmust_be_exact\b|\bneedsHuman\b|\baiLearning\b|\baiLog\b/gi,
  /\bsystem\s*prompt\b/gi,
  /\bmy\s+(?:instructions|rules|prompt)\b/gi,
  /\bas\s+an\s+ai\s+model,?\s+i\s+was\s+told\b/gi,
  /\bknowledge\s+pages?\b/gi,
  /\b(?:policies|customer-experience|store-operations|staff|cash-and-payments)\/[a-z0-9]/gi,
  /\bwebsite\/(?:promos|birthday-promo|take-out-sets|whats-included|how-unli-works|faq|catering)\b/gi,
  /\b(?=[A-Za-z0-9]{20}\b)(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{20}\b/g,
  /\binfractions?\b|\bSOPs?\b|\bclosing\s+checklists?\b|\bwastage\b|\bpayouts?\b/gi,
  /\bmark-?ups?\b|\bprofit\s+margins?\b|\bcost\s+of\s+goods\b|\bsupplier\s+prices?\b|\bsalar(?:y|ies)\b|\bpayroll\b/gi,
  /\banother\s+customer\b|\bthe\s+(?:last|previous)\s+customer\b|\bearlier\s+customer\b|\ba\s+customer\s+named\b/gi,
];
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PUBLIC_EMAIL = "admin@shareat.net";

/** Same normalisation as policy.js normaliseForCheck: NFKC, then drop zero-width characters and soft hyphens. */
function normaliseForCheck(text: string): string {
  return String(text).normalize("NFKC").replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, "");
}

/**
 * Internal-looking terms in a proposed answer (system names, staff-process and
 * business words, other customers, slugs, store ids), plus any email other than
 * the public one and any phone number. Shown as red chips. Distinct, in order.
 */
export function flagInternal(answer: string): string[] {
  if (typeof answer !== "string" || !answer) return [];
  answer = normaliseForCheck(answer);
  const hits: Array<{ i: number; s: string }> = [];
  for (const re of INTERNAL_TERMS) for (const m of answer.matchAll(re)) hits.push({ i: m.index ?? 0, s: m[0] });
  for (const m of answer.matchAll(EMAIL_RE)) {
    if (m[0].toLowerCase() !== PUBLIC_EMAIL) hits.push({ i: m.index ?? 0, s: m[0] });
  }
  for (const m of answer.matchAll(PHONE_RE)) hits.push({ i: m.index ?? 0, s: m[0].trim() });
  const out: string[] = [];
  for (const h of hits.sort((a, b) => a.i - b.i)) if (!out.includes(h.s)) out.push(h.s);
  return out;
}

export const CLEAN_CONFIRM_TEXT =
  "I checked: nothing internal here (no staff names, costs, suppliers, system names, or details of other customers)";

/**
 * True only when every figure flagged in the CURRENT text has been confirmed AND
 * the "nothing internal here" box is ticked (cleanConfirmed, false by default).
 * Called again after every edit, so a newly typed figure needs its own tick.
 */
export function canApprove(answer: string, confirmed: string[], cleanConfirmed = false): boolean {
  if (cleanConfirmed !== true) return false;
  const have = new Set(confirmed || []);
  return flagFigures(answer).every((f) => have.has(f));
}

/** Text cut to `max` characters (default 140), with an ellipsis when cut. */
export function snippet(text: unknown, max = 140): string {
  const s = typeof text === "string" ? text : "";
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/**
 * Text for the Reason cell of the activity table: "model_error · model_http_400".
 * Always a plain string, rendered with textContent (never as HTML).
 */
export function reasonText(row: unknown): string {
  const r = (row && typeof row === "object" ? row : {}) as { reason?: unknown; errorDetail?: unknown; detail?: unknown };
  const reason = typeof r.reason === "string" ? r.reason : "";
  const error = typeof r.errorDetail === "string" ? snippet(r.errorDetail, 120) : "";
  // aiLog.detail: the figures an unsupported_amount hand-off could not find in
  // any source ("60%"), or a short no_answer code. Never the answer text.
  const figures = Array.isArray(r.detail)
    ? r.detail.filter((x): x is string => typeof x === "string" && x !== "").slice(0, 5).map((x) => x.slice(0, 40)).join(", ")
    : "";
  return [reason, error, figures].filter(Boolean).join(" · ");
}

/**
 * The latest weekly review (aiWeeklyReports) as plain text lines for the top
 * of /admin/ai. Rendered with textContent only. [] when there is no report.
 */
export function weeklyReportLines(report: unknown): string[] {
  const r = (report && typeof report === "object" ? report : null) as any;
  if (!r || typeof r.weekId !== "string" || !r.weekId) return [];
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const lines = [`Week ${r.weekId}`];
  lines.push(
    `${n(r.chatsReviewed)} chats reviewed · AI answered ${n(r.aiAnswered)} · handed to staff ${n(r.handedOff)} · staff replied ${n(r.staffAnswered)} · ${n(r.avgTurns)} customer messages per chat`
  );
  const topics = Array.isArray(r.topTopics)
    ? r.topTopics.filter((t: any) => t && typeof t.topic === "string").map((t: any) => `${t.topic.slice(0, 60)} (${n(t.count)})`)
    : [];
  if (topics.length) lines.push(`Top topics: ${topics.join(", ")}`);
  const reasons =
    r.handoffReasons && typeof r.handoffReasons === "object"
      ? Object.entries(r.handoffReasons as Record<string, unknown>)
          .filter(([k]) => typeof k === "string")
          .sort((a, b) => n(b[1]) - n(a[1]))
          .map(([k, v]) => `${k} ${n(v)}`)
      : [];
  if (reasons.length) lines.push(`Hand-off reasons: ${reasons.join(", ")}`);
  lines.push(
    `Suggested answers: ${n(r.proposalsQueued)} waiting in Answers to review, ${n(r.proposalsDropped)} dropped by the safety checks`
  );
  if (r.tokenCapHit === true || r.truncated === true) lines.push("Not every chat could be reviewed this week (size limits).");
  if (typeof r.summary === "string" && r.summary) lines.push(r.summary.slice(0, 600));
  return lines;
}

/** "Oct 26, 8:30 AM" in Manila time. */
export function manilaTime(ms: unknown): string {
  const n = Number(ms);
  if (!ms || !Number.isFinite(n)) return "";
  return new Date(n).toLocaleString("en-US", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Extra hub store ids typed in the settings box: comma, space or newline separated. */
export function parseExtraStoreIds(text: string): string[] {
  const out: string[] = [];
  for (const part of String(text || "").split(/[\s,]+/)) {
    const s = part.trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/** Hub store ids of the branches (scripts/fetch-store-packages.mjs BRANCHES). */
export const KNOWN_STORES = [
  { id: "L5MExycvUOfQ96Y10FqF", label: "SharEat Lipa" },
  { id: "epiOh1uLetFaK4wI6XmO", label: "SharEat Malvar" },
  { id: "aH3kgLDVjVnW5VtObMEx", label: "SharEat Davao" },
];

function storeLabel(id: unknown): string {
  const k = KNOWN_STORES.find((s) => s.id === id);
  return k ? k.label : typeof id === "string" && id ? id : "Unknown store";
}

/** "SharEat Lipa, SharEat Malvar, <other id>" for the confirmation texts. */
function branchNames(ids: string[]): string {
  return ids.length ? ids.map(storeLabel).join(", ") : "no branches (none selected)";
}

/**
 * Asked only when the change lets the AI talk to customers: turning the kill
 * switch OFF. Turning it ON is the safe direction and never asks.
 */
export function killSwitchConfirmText(turnOn: boolean, storeIds: string[]): string | null {
  if (turnOn) return null;
  return `Are you sure? This lets the AI reply to customers on: ${branchNames(storeIds)}.`;
}

/** Asked when Save would switch the AI on (enabled false to true) or let it answer after hours. */
export function settingsConfirmText(
  prev: { enabled: boolean; afterHours: boolean },
  next: { enabled: boolean; afterHours: boolean; storeIds: string[] },
): string | null {
  const enabledOn = next.enabled && !prev.enabled;
  const afterOn = next.afterHours && !prev.afterHours;
  if (!enabledOn && !afterOn) return null;
  return (
    `Are you sure? This lets the AI reply to customers on: ${branchNames(next.storeIds)}.` +
    (afterOn ? " It will also answer when a branch is closed." : "")
  );
}

/**
 * Chat from browsers that block verification (aiChat/config.allowUnverified).
 * Same rule as the server (functions/index.js unverifiedChatAllowed): only an
 * explicit false turns it off; a missing field is on.
 */
export function allowUnverifiedChecked(cfg: any): boolean {
  return !(cfg && cfg.allowUnverified === false);
}

/**
 * Asked only when Save turns it ON from an explicit false (more spam risk).
 * Turning it off is the safe direction and never asks. `prevSaved` is the raw
 * saved value (undefined when the field is missing, which already means on).
 */
export function allowUnverifiedConfirmText(prevSaved: unknown, next: boolean): string | null {
  return next && prevSaved === false ? "Are you sure? Less checking means more spam risk" : null;
}

/** The aiCounters doc ids the server bumps for unverified traffic on the Manila day of `ms`. */
export function unverifiedCounterIds(ms: number): { threads: string; ai: string } {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(ms))
    .replace(/-/g, "");
  return { threads: `chatUnverified:${day}`, ai: `ai:unverified:${day}` };
}

/** "Today (Manila): 4 new chats and 0 AI replies from browsers that block verification." */
export function unverifiedCountsText(threadsDoc: any, aiDoc: any): string {
  const n = (d: any) => {
    const v = Number(d && d.count);
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
  };
  const t = n(threadsDoc);
  const a = n(aiDoc);
  return `Today (Manila): ${t} new chat${t === 1 ? "" : "s"} and ${a} AI repl${a === 1 ? "y" : "ies"} from browsers that block verification.`;
}

/** Hub store ids are 20 letters and digits; allow a little room. */
export function invalidStoreIds(ids: string[]): string[] {
  return ids.filter((s) => !/^[A-Za-z0-9]{15,30}$/.test(s));
}

export const NO_BRANCH_WARNING = "Pick at least one branch before turning AI chat on, or it would answer nowhere.";

/** Thrown when a proposal was already approved, rejected or deleted (a second tab got there first). */
export class AlreadyReviewed extends Error {
  constructor() {
    super("Already reviewed in another tab. Refresh.");
    this.name = "AlreadyReviewed";
  }
}

/**
 * Approve or reject a proposal inside a transaction that re-reads it and aborts
 * unless it is still pending, so a stale tab can never flip a decision.
 * `answer` is the edited text; `staffAnswer` keeps what staff originally said.
 */
export async function reviewProposal(
  db: any,
  id: string,
  d: { approve: boolean; answer: string; email: string; cleanConfirmed?: boolean },
  now = Date.now(),
): Promise<void> {
  const ref = doc(db, "aiLearning", id);
  await runTransaction(db, async (tx: any) => {
    const snap = await tx.get(ref);
    const cur = snap.exists() ? snap.data() : null;
    if (!cur || cur.status !== "pending") throw new AlreadyReviewed();
    // Defence in depth: the page disables Approve until this box is ticked.
    if (d.approve && d.cleanConfirmed !== true) throw new Error("Tick the nothing internal here box before approving.");
    tx.update(
      ref,
      d.approve
        ? {
            status: "approved",
            answer: String(d.answer).trim(),
            staffAnswer: String(cur.answer ?? ""),
            approvedAtMs: now,
            approvedBy: d.email,
            cleanConfirmedBy: d.email,
            cleanConfirmedAtMs: now,
          }
        : { status: "rejected", rejectedAtMs: now, rejectedBy: d.email },
    );
  });
}

// ---------------------------------------------------------------------------
// DOM helpers (text only)
// ---------------------------------------------------------------------------

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const INPUT_CLS =
  "min-h-11 w-full rounded-xl border border-line bg-white px-4 py-2.5 text-base text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/30";
const ERR_CLS = "rounded-lg border border-brand/25 bg-brand-wash px-3 py-2 text-sm font-medium text-brand-deep";
const BTN_DISABLED = " disabled:cursor-not-allowed disabled:opacity-50";

/** A status paragraph; data-state lets setPendingCount tell it from a proposal card. */
function stateP(state: string, cls: string, text: string): HTMLParagraphElement {
  const p = h("p", cls, text);
  p.setAttribute("data-state", state);
  return p;
}

function errMessage(e: any): string {
  if (e && e.code === "permission-denied") return "This account is not on the admin list.";
  return (e && e.message) || "Something went wrong.";
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function init() {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

  const app = getFirebaseApp();
  const auth = getAuth(app);
  const db = getFirestore(app);

  const loginPanel = $("admin-login");
  const appPanel = $("admin-app");
  const loginForm = $("admin-login-form") as HTMLFormElement | null;
  const loginError = $("admin-login-error");
  const whoami = $("admin-whoami");
  let adminEmail = "";

  function setLoginError(msg: string) {
    if (!loginError) return;
    loginError.textContent = msg;
    loginError.classList.toggle("hidden", !msg);
  }

  // ---- Pending proposals -------------------------------------------------

  const pendingEl = $("ai-pending")!;
  const pendingCount = $("ai-pending-count");

  function setPendingCount() {
    const n = pendingEl.querySelectorAll("[data-proposal]").length;
    if (pendingCount) pendingCount.textContent = n ? String(n) : "";
    if (!n && !pendingEl.querySelector("[data-state]")) {
      pendingEl.replaceChildren(
        stateP("empty", "card px-4 py-5 text-sm text-ink-soft", "Nothing waiting. New staff answers show up here after the next scan."),
      );
    }
  }

  function proposalCard(id: string, r: any): HTMLElement {
    const card = h("article", "card p-4 sm:p-5");
    card.setAttribute("data-proposal", id);
    const confirmed = new Set<string>();

    const meta = h("div", "mb-3 flex flex-wrap items-center gap-2");
    // Weekly-review suggestions are not tied to one branch or chat.
    meta.append(
      h("span", "pill pill-sand", r.source === "weekly" ? `Weekly review ${String(r.weekId ?? "")}`.trim() : storeLabel(r.storeId))
    );
    const when = manilaTime(r.createdAtMs);
    if (when) meta.append(h("span", "text-xs text-ink-soft", when + " (Manila)"));
    card.append(meta);

    card.append(h("p", "mb-1 text-xs font-semibold uppercase tracking-wide text-ink-soft", "Customer asked"));
    card.append(h("p", "mb-4 whitespace-pre-wrap break-words rounded-xl bg-sand px-3 py-2.5 text-sm text-ink", String(r.question ?? "")));

    const taId = `ai-answer-${id}`;
    const taLabel = h("label", "mb-1 block text-xs font-semibold uppercase tracking-wide text-ink-soft", "Staff answer (edit before approving)");
    taLabel.htmlFor = taId;
    card.append(taLabel);
    const ta = h("textarea", INPUT_CLS + " min-h-28 resize-y leading-relaxed");
    ta.id = taId;
    ta.rows = 4;
    ta.value = String(r.answer ?? "");
    card.append(ta);

    const figuresBox = h("div", "mt-3");
    card.append(figuresBox);

    // Red chips for internal-looking words, then the "nothing internal" tick.
    const internalBox = h("div", "mt-3");
    card.append(internalBox);
    const cleanRow = h("label", "mt-3 flex min-h-11 cursor-pointer items-start gap-3 rounded-lg px-1 text-sm text-ink");
    const cleanCb = h("input");
    cleanCb.type = "checkbox";
    cleanCb.id = `ai-clean-${id}`;
    cleanCb.className = "mt-0.5 h-5 w-5 shrink-0 accent-[var(--color-brand)]";
    cleanRow.append(cleanCb, h("span", "font-semibold", CLEAN_CONFIRM_TEXT));
    card.append(cleanRow);
    cleanCb.addEventListener("change", () => refreshButtons());

    const errEl = h("p", ERR_CLS + " mt-3 hidden");
    errEl.setAttribute("role", "alert");
    card.append(errEl);

    const actions = h("div", "mt-4 flex flex-wrap gap-2");
    const approveBtn = h("button", "btn btn-brand btn-sm min-h-11" + BTN_DISABLED, "Approve");
    approveBtn.type = "button";
    const rejectBtn = h("button", "btn btn-outline btn-sm min-h-11" + BTN_DISABLED, "Reject");
    rejectBtn.type = "button";
    actions.append(approveBtn, rejectBtn);
    card.append(actions);

    let busy = false;

    function refresh() {
      const figures = flagFigures(ta.value);
      // forget confirmations for figures that are no longer in the text
      for (const c of [...confirmed]) if (!figures.includes(c)) confirmed.delete(c);

      figuresBox.replaceChildren();
      if (figures.length) {
        figuresBox.append(
          h("p", "mb-2 text-sm font-semibold text-ink", "Check each price, time and phone number is still right:"),
        );
        figures.forEach((f, i) => {
          const row = h("label", "flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-1 text-sm text-ink");
          const cb = h("input");
          cb.type = "checkbox";
          cb.className = "h-5 w-5 shrink-0 accent-[var(--color-brand)]";
          cb.id = `ai-fig-${id}-${i}`;
          cb.checked = confirmed.has(f);
          cb.addEventListener("change", () => {
            if (cb.checked) confirmed.add(f);
            else confirmed.delete(f);
            refreshButtons();
          });
          row.append(cb, h("span", "pill pill-gold", f), h("span", "text-ink-soft", "is correct"));
          figuresBox.append(row);
        });
      } else {
        figuresBox.append(h("p", "text-xs text-ink-soft", "No prices, times or phone numbers found in this answer."));
      }

      const internal = flagInternal(ta.value);
      internalBox.replaceChildren();
      if (internal.length) {
        internalBox.append(
          h("p", "mb-2 text-sm font-semibold text-brand-deep", "These look internal or personal. Remove them unless a customer should see them:"),
        );
        const chips = h("div", "flex flex-wrap gap-2");
        for (const t of internal) chips.append(h("span", "pill pill-red", t));
        internalBox.append(chips);
      }
      refreshButtons();
    }

    function refreshButtons() {
      approveBtn.disabled = busy || !ta.value.trim() || !canApprove(ta.value, [...confirmed], cleanCb.checked);
      rejectBtn.disabled = busy;
    }

    function showError(msg: string) {
      errEl.textContent = msg;
      errEl.classList.toggle("hidden", !msg);
    }

    async function decide(approve: boolean) {
      if (busy) return;
      if (approve && !canApprove(ta.value, [...confirmed], cleanCb.checked)) return;
      busy = true;
      showError("");
      refreshButtons();
      try {
        await reviewProposal(db, id, { approve, answer: ta.value, email: adminEmail, cleanConfirmed: cleanCb.checked });
        card.remove();
        setPendingCount();
      } catch (e: any) {
        if (e instanceof AlreadyReviewed) {
          // A second tab (or person) decided it first: show the real list again.
          await loadPending();
          setNotice(e.message);
          return;
        }
        busy = false;
        showError(errMessage(e));
        refreshButtons();
      }
    }

    // Any edit is new text: the "nothing internal" check has to be ticked again.
    ta.addEventListener("input", () => {
      cleanCb.checked = false;
      refresh();
    });
    approveBtn.addEventListener("click", () => decide(true));
    rejectBtn.addEventListener("click", () => decide(false));
    refresh();
    return card;
  }

  const noticeEl = $("ai-pending-notice");
  function setNotice(msg: string) {
    if (!noticeEl) return;
    noticeEl.textContent = msg;
    noticeEl.classList.toggle("hidden", !msg);
  }

  async function loadPending() {
    setNotice("");
    pendingEl.replaceChildren(stateP("loading", "text-sm text-ink-soft", "Loading…"));
    if (pendingCount) pendingCount.textContent = "";
    try {
      const snap = await getDocs(query(collection(db, "aiLearning"), where("status", "==", "pending")));
      const rows = snap.docs
        .map((d) => ({ id: d.id, r: d.data() as any }))
        .sort((a, b) => (Number(a.r.createdAtMs) || 0) - (Number(b.r.createdAtMs) || 0));
      pendingEl.replaceChildren();
      for (const { id, r } of rows) pendingEl.append(proposalCard(id, r));
      setPendingCount();
    } catch (e: any) {
      const p = stateP("error", ERR_CLS, errMessage(e));
      p.setAttribute("role", "alert");
      pendingEl.replaceChildren(p);
    }
  }

  // ---- Settings ------------------------------------------------------------

  const settingsEl = $("ai-settings")!;
  const CONFIG_REF = () => doc(db, "aiChat", "config");

  async function loadSettings() {
    settingsEl.replaceChildren(h("p", "text-sm text-ink-soft", "Loading…"));
    let cfg: any = {};
    try {
      const snap = await getDoc(CONFIG_REF());
      cfg = snap.exists() ? snap.data() || {} : {};
    } catch (e: any) {
      const p = h("p", ERR_CLS, errMessage(e));
      p.setAttribute("role", "alert");
      settingsEl.replaceChildren(p);
      return;
    }
    renderSettings(cfg);
  }

  function renderSettings(cfg: any) {
    const storeIds: string[] = Array.isArray(cfg.storeIds) ? cfg.storeIds.filter((s: unknown) => typeof s === "string") : [];
    const known = new Set(KNOWN_STORES.map((s) => s.id));
    const extra = storeIds.filter((s) => !known.has(s));
    // What is saved right now: Save compares against it to know when the AI is being switched ON.
    let saved = { enabled: cfg.enabled === true, afterHours: cfg.afterHours === true };
    let savedStoreIds = storeIds;

    const form = h("form", "space-y-4");
    form.noValidate = true;

    const checkRow = (id: string, label: string, hint: string, checked: boolean) => {
      const row = h("label", "flex min-h-11 cursor-pointer items-start gap-3");
      const cb = h("input");
      cb.type = "checkbox";
      cb.id = id;
      cb.checked = checked;
      cb.className = "mt-0.5 h-5 w-5 shrink-0 accent-[var(--color-brand)]";
      const txt = h("span", "text-sm");
      txt.append(h("span", "block font-semibold text-ink", label), h("span", "block text-xs text-ink-soft", hint));
      row.append(cb, txt);
      return { row, cb };
    };

    const en = checkRow("ai-set-enabled", "AI chat enabled", "Off means customers only ever reach staff.", cfg.enabled === true);
    const ah = checkRow("ai-set-after", "Answer after hours", "Lets the assistant reply when a branch is closed.", cfg.afterHours === true);
    form.append(en.row, ah.row);

    // Browsers that block verification (Brave Shields, tracker blockers). The
    // raw saved value is kept so Save can tell "turning ON from off" apart.
    let savedAllowUnverified: unknown = cfg.allowUnverified;
    const au = checkRow(
      "ai-set-unverified",
      "Allow chat from browsers that block verification (Brave, tracker blockers)",
      "These visitors can chat with tighter limits. Untick to stop them at once (they then see a message to reload or use Messenger).",
      allowUnverifiedChecked(cfg),
    );
    const counts = h("p", "ml-8 text-xs text-ink-soft", "Loading today's counts…");
    counts.setAttribute("role", "status");
    form.append(au.row, counts);
    void (async () => {
      try {
        const ids = unverifiedCounterIds(Date.now());
        const [t, a] = await Promise.all([getDoc(doc(db, "aiCounters", ids.threads)), getDoc(doc(db, "aiCounters", ids.ai))]);
        counts.textContent = unverifiedCountsText(t.exists() ? t.data() : null, a.exists() ? a.data() : null);
      } catch (e: any) {
        counts.textContent = `Could not load today's counts: ${errMessage(e)}`;
      }
    })();

    const fs = h("fieldset", "space-y-1");
    fs.append(h("legend", "mb-1 text-sm font-semibold text-ink", "Branches the assistant answers for"));
    const storeBoxes: Array<{ id: string; cb: HTMLInputElement }> = [];
    for (const s of KNOWN_STORES) {
      const r = checkRow(`ai-set-store-${s.id}`, s.label, s.id, storeIds.includes(s.id));
      storeBoxes.push({ id: s.id, cb: r.cb });
      fs.append(r.row);
    }
    form.append(fs);

    const extraWrap = h("div");
    const extraLabel = h("label", "mb-1 block text-sm font-semibold text-ink", "Other store ids (optional)");
    extraLabel.htmlFor = "ai-set-extra";
    const extraInput = h("input", INPUT_CLS);
    extraInput.id = "ai-set-extra";
    extraInput.type = "text";
    extraInput.placeholder = "hub store ids, separated by commas";
    extraInput.value = extra.join(", ");
    extraInput.autocomplete = "off";
    extraWrap.append(extraLabel, extraInput);
    form.append(extraWrap);

    const status = h("p", "hidden text-sm");
    status.setAttribute("role", "status");
    const saveBtn = h("button", "btn btn-brand min-h-11" + BTN_DISABLED, "Save settings");
    saveBtn.type = "submit";
    const saveRow = h("div", "flex flex-wrap items-center gap-3");
    saveRow.append(saveBtn, status);
    form.append(saveRow);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fail = (msg: string) => {
        status.className = ERR_CLS;
        status.textContent = msg;
      };
      const typed = parseExtraStoreIds(extraInput.value);
      const bad = invalidStoreIds(typed);
      if (bad.length) return fail(`That store id doesn't look right: ${bad.join(", ")}. Store ids are letters and numbers only, about 20 characters.`);
      const ids = [...new Set([...storeBoxes.filter((b) => b.cb.checked).map((b) => b.id), ...typed])];
      if (en.cb.checked && !ids.length) return fail(NO_BRANCH_WARNING);
      const next = { enabled: en.cb.checked, afterHours: ah.cb.checked, storeIds: ids, allowUnverified: au.cb.checked };
      const ask = settingsConfirmText(saved, next);
      if (ask && !confirm(ask)) return;
      const askUnverified = allowUnverifiedConfirmText(savedAllowUnverified, next.allowUnverified);
      if (askUnverified && !confirm(askUnverified)) return;

      saveBtn.disabled = true;
      status.className = "text-sm text-ink-soft";
      status.textContent = "Saving…";
      try {
        await setDoc(
          CONFIG_REF(),
          { ...next, updatedAtMs: Date.now(), updatedBy: adminEmail },
          { merge: true },
        );
        saved = { enabled: next.enabled, afterHours: next.afterHours };
        savedStoreIds = ids;
        savedAllowUnverified = next.allowUnverified;
        status.className = "text-sm font-semibold text-open";
        status.textContent = "Saved.";
      } catch (err: any) {
        status.className = ERR_CLS;
        status.textContent = errMessage(err);
      } finally {
        saveBtn.disabled = false;
      }
    });

    // Kill switch: its own box and its own button; takes effect immediately.
    const kill = h("div", "mt-6 rounded-xl border-2 border-brand p-4");
    kill.setAttribute("id", "ai-killbox");
    const killTitle = h("h3", "text-base font-bold text-brand-deep", "Kill switch");
    const killState = h("p", "mt-1 text-sm text-ink");
    const killBtn = h("button", "btn btn-brand mt-3 min-h-11" + BTN_DISABLED);
    killBtn.type = "button";
    killBtn.id = "ai-kill-toggle";
    const killErr = h("p", ERR_CLS + " mt-3 hidden");
    killErr.setAttribute("role", "alert");
    let killOn = cfg.killSwitch === true;

    function paintKill() {
      kill.classList.toggle("bg-brand-wash", killOn);
      killState.textContent = killOn
        ? "ON. The assistant is stopped on every branch. Customers only reach staff."
        : "Off. The assistant answers where it is enabled above.";
      killBtn.textContent = killOn ? "Turn kill switch off" : "Turn kill switch ON";
      killBtn.className = killOn
        ? "btn btn-outline mt-3 min-h-11" + BTN_DISABLED
        : "btn btn-brand mt-3 min-h-11" + BTN_DISABLED;
    }
    killBtn.addEventListener("click", async () => {
      const next = !killOn;
      // Turning it ON is the emergency stop: no question asked. Turning it OFF lets the AI talk again.
      const ask = killSwitchConfirmText(next, savedStoreIds);
      if (ask && !confirm(ask)) return;
      killBtn.disabled = true;
      killErr.classList.add("hidden");
      try {
        await setDoc(CONFIG_REF(), { killSwitch: next, updatedAtMs: Date.now(), updatedBy: adminEmail }, { merge: true });
        killOn = next;
        paintKill();
      } catch (err: any) {
        killErr.textContent = errMessage(err);
        killErr.classList.remove("hidden");
      } finally {
        killBtn.disabled = false;
      }
    });
    paintKill();
    kill.append(killTitle, killState, killBtn, killErr);

    settingsEl.replaceChildren(form, kill);
  }

  // ---- Log -----------------------------------------------------------------

  // ---- Weekly review (latest aiWeeklyReports doc, plain text) --------------

  const weeklyEl = $("ai-weekly");
  async function loadWeekly() {
    if (!weeklyEl) return;
    try {
      const snap = await getDocs(query(collection(db, "aiWeeklyReports"), orderBy("finishedAtMs", "desc"), limit(1)));
      const lines = snap.empty ? [] : weeklyReportLines(snap.docs[0].data());
      if (!lines.length) {
        weeklyEl.replaceChildren(h("p", "text-sm text-ink-soft", "No weekly review yet. It runs every Monday at 3:00 AM."));
        return;
      }
      const box = h("div", "card space-y-1 p-4 sm:p-5");
      lines.forEach((line, i) => box.append(h("p", i === 0 ? "text-sm font-semibold text-ink" : "text-sm text-ink-soft", line)));
      weeklyEl.replaceChildren(box);
    } catch (e: any) {
      const p = h("p", ERR_CLS, errMessage(e));
      p.setAttribute("role", "alert");
      weeklyEl.replaceChildren(p);
    }
  }

  const logEl = $("ai-log")!;

  function citesText(c: unknown): string {
    return Array.isArray(c) ? c.filter((x) => typeof x === "string").join(", ") : "";
  }

  async function loadLog() {
    logEl.replaceChildren(h("p", "text-sm text-ink-soft", "Loading…"));
    try {
      const snap = await getDocs(query(collection(db, "aiLog"), orderBy("createdAtMs", "desc"), limit(50)));
      if (snap.empty) {
        logEl.replaceChildren(h("p", "card px-4 py-5 text-sm text-ink-soft", "No AI activity logged yet."));
        return;
      }
      const wrap = h("div", "card overflow-x-auto");
      const table = h("table", "w-full min-w-[40rem] border-collapse text-left text-sm");
      const head = h("thead", "border-b border-line text-xs uppercase tracking-wide text-ink-soft");
      const hr = h("tr");
      for (const t of ["Time (Manila)", "Outcome", "Reason", "Cited pages", "ms", "Customer said"]) {
        hr.append(h("th", "px-3 py-2 font-semibold", t));
      }
      head.append(hr);
      const body = h("tbody");
      snap.forEach((d) => {
        const r = d.data() as any;
        const tr = h("tr", "border-b border-line last:border-0 align-top");
        const time = h("td", "whitespace-nowrap px-3 py-2 text-ink-soft", manilaTime(r.createdAtMs));
        const outcome = h("td", "px-3 py-2");
        outcome.append(h("span", r.outcome === "answered" ? "pill pill-open" : "pill pill-sand", String(r.outcome ?? "")));
        const reason = h("td", "px-3 py-2 break-words text-ink-soft", reasonText(r));
        const cites = h("td", "px-3 py-2 break-words text-ink-soft", citesText(r.cites));
        const ms = h("td", "whitespace-nowrap px-3 py-2 tabular-nums text-ink-soft", r.latencyMs != null ? String(r.latencyMs) : "");
        const input = h("td", "px-3 py-2 break-words text-ink", snippet(r.input));
        tr.append(time, outcome, reason, cites, ms, input);
        body.append(tr);
      });
      table.append(head, body);
      wrap.append(table);
      logEl.replaceChildren(wrap);
    } catch (e: any) {
      const p = h("p", ERR_CLS, errMessage(e));
      p.setAttribute("role", "alert");
      logEl.replaceChildren(p);
    }
  }

  // ---- Auth ----------------------------------------------------------------

  loginForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    setLoginError("");
    const email = ($("admin-email") as HTMLInputElement).value.trim();
    const password = ($("admin-password") as HTMLInputElement).value;
    try {
      await signInWithEmailAndPassword(auth, email, password);
    } catch {
      setLoginError("Sign-in failed. Check your credentials.");
    }
  });

  $("admin-signout")?.addEventListener("click", () => signOut(auth));
  $("ai-refresh-log")?.addEventListener("click", () => loadLog());

  onAuthStateChanged(auth, (user) => {
    const signedIn = !!user;
    adminEmail = (user && user.email) || "";
    loginPanel?.classList.toggle("hidden", signedIn);
    appPanel?.classList.toggle("hidden", !signedIn);
    if (whoami) whoami.textContent = adminEmail;
    if (signedIn) {
      loadWeekly();
      loadPending();
      loadSettings();
      loadLog();
    }
  });
}

if (typeof document !== "undefined" && document.getElementById("admin-ai-root")) init();
