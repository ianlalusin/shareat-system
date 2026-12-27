// Live-chat widget behaviour. Visitor picks a branch + name, messages route to
// that branch's POS cashier inbox via App-Check Cloud Functions; staff replies
// are polled back. A thread id is kept in localStorage so the chat resumes.

import { appCheckedFetch, getAppCheckInstance, publicFetch } from "../lib/firebase-lazy";
import { friendlyError, showFallbackContact } from "../lib/friendly-error";
import { isWired } from "../lib/site-api";
import { findBranchByV1Id, isV2StoreId, readEmbeddedBranches, renderUnwiredNotice } from "../lib/site-branches";

type Location = {
  storeId: string;
  displayName: string;
  fbPageLink: string | null;
  // The branch's public phone line (null when it has none). Shown as a link
  // when a send cannot go through.
  phone?: string | null;
  // Set by /api/chat-locations. A closed branch is only listed when the AI
  // after-hours mode is on, so a closed one always has an assistant to talk to.
  open?: boolean;
  opensAtLabel?: string;
  // True only when the AI assistant answers for this branch right now. Missing
  // or false = AI off: the widget then shows none of the assistant extras.
  ai?: boolean;
};
// `byAi` marks the assistant's replies (stored server-side as sender "staff").
type ChatMsg = { id: string; sender: "customer" | "staff"; text: string; createdAtMs: number; byAi?: boolean };
// `contactSent` and `closed` are only ever written by the general widget; the
// order chat has its own slot and never reads them.
type Saved = {
  storeId: string;
  threadId: string;
  customerName: string;
  phone: string | null;
  contactSent?: boolean;
  closed?: boolean;
  // Set when a send on a closed branch got no reply: the closed-hours line shows
  // until a staff or AI message newer than this (server ms) arrives.
  noReplyAfterMs?: number;
};
type SavedOrder = Saved & { orderId: string; token: string };

// The general widget waits at most 5 s for an App Check token: a browser that
// blocks reCAPTCHA never gets one, and the chat then goes out unverified
// (tighter server limits) instead of hanging. Order chat does NOT pass this:
// it keeps the original unbounded wait, like the shop and reservations.
const CHAT_TOKEN_WAIT = { boundedWaitMs: 5000 };

const LS_KEY = "shareat:chat";
const POLL_MS = 3500;

// "Message us" invite pill. Its own slot — it never touches the thread state in
// LS_KEY. Delayed so it reads as an offer once the visitor has settled on the
// page, not as a pop-up the moment it loads.
const INVITE_KEY = `${LS_KEY}:invite-dismissed`;
const INVITE_DELAY_MS = 2500;

// One localStorage slot per conversation. The site-wide widget keeps the bare
// key it has always used; an order thread gets its own namespaced slot, so a
// customer chatting from the widget and from their order page does not have one
// clobber the other.
export function chatStorageKey(orderId?: string | null): string {
  return orderId ? `${LS_KEY}:order:${orderId}` : LS_KEY;
}

export function readChatState<T extends Saved>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const p = JSON.parse(raw);
    if (p && typeof p.storeId === "string" && typeof p.threadId === "string") return p as T;
  } catch {}
  return null;
}
export function writeChatState(key: string, s: Saved | null) {
  try {
    if (s) localStorage.setItem(key, JSON.stringify(s));
    else localStorage.removeItem(key);
  } catch {}
}

// The assistant's closed-branch hand-off. Duplicated from functions/ai/policy.js
// (CLOSED_HANDOFF) because the client never imports server code; a test loads
// policy.js and fails if the two ever drift apart.
export const CLOSED_HANDOFF_PREFIX =
  "No staff are available to answer this right now. You can leave your contact info (a phone number or email) and we'll get back to you.";
// What the "Talk to a person" button sends; the server's escalation rule hands off.
export const TALK_TO_PERSON_TEXT = "I'd like to talk to a person";
// What the server stores when contact info is left (see chatContact).
const CONTACT_MESSAGE_PREFIX = "Contact info:";

// Who a bubble is from. The AI is always labelled as such; people at the branch
// show as the branch, not the individual staffer.
export function senderLabel(
  m: { sender: string; byAi?: boolean },
  storeName: string,
): { name: string; ai: boolean } {
  if (m.sender === "customer") return { name: "You", ai: false };
  if (m.byAi === true) return { name: "Porky · SharEat assistant", ai: true };
  return { name: storeName, ai: false };
}

// Porky, the mascot: a still image (never animated), decorative, 28px round.
export const PORKY_SRC = "/mascot/porky-still.webp";

// People at the branch wear the SharEat logo mark instead, so the AI and a human
// can never be mistaken for each other. Small 256px file, shown at 28px.
export const STAFF_AVATAR_SRC = "/logo-icon.png";

function avatarImg(src: string): HTMLElement {
  const img = document.createElement("img");
  img.className = "h-7 w-7 shrink-0 rounded-full border border-line bg-white object-contain";
  img.setAttribute("src", src);
  img.setAttribute("alt", "");
  img.setAttribute("width", "28");
  img.setAttribute("height", "28");
  img.setAttribute("loading", "lazy");
  img.setAttribute("decoding", "async");
  img.setAttribute("aria-hidden", "true");
  return img;
}

function porkyAvatar(): HTMLElement {
  return avatarImg(PORKY_SRC);
}

function staffAvatar(): HTMLElement {
  return avatarImg(STAFF_AVATAR_SRC);
}

// The thinking bubble's gray progress line, so the visitor can see the app is not
// stuck while the server (or the AI) takes its time. Stage changes at 5 s and 12 s.
export type TypingStage = 0 | 1 | 2;
export const TYPING_STAGE_MS: readonly [number, number] = [5000, 12000];

export function typingStage(elapsedMs: number): TypingStage {
  if (!(elapsedMs >= TYPING_STAGE_MS[0])) return 0;
  return elapsedMs >= TYPING_STAGE_MS[1] ? 2 : 1;
}

// With the assistant off the wording is neutral: no Porky, nothing about AI.
export function typingCaption(stage: TypingStage, aiOn: boolean): string {
  if (aiOn) {
    if (stage === 0) return "Porky is typing…";
    if (stage === 1) return "Still working on your question…";
    return "Taking a little longer than usual. Hang tight, we're still on it.";
  }
  if (stage === 0) return "Sending…";
  if (stage === 1) return "Waiting for the branch…";
  return "Taking a little longer than usual. Hang tight.";
}

// Offer the contact box only under the assistant's closed-branch hand-off, and
// only until the customer has left a contact after it.
export function shouldOfferContact(
  messages: Array<{ byAi?: boolean; text: string; sender?: string }>,
  closed: boolean,
): boolean {
  if (!closed) return false;
  let lastAi = -1;
  for (let i = 0; i < messages.length; i++) if (messages[i].byAi === true) lastAi = i;
  if (lastAi < 0) return false;
  if (!String(messages[lastAi].text || "").startsWith(CLOSED_HANDOFF_PREFIX)) return false;
  for (let i = lastAi + 1; i < messages.length; i++) {
    const m = messages[i];
    if (m.byAi === true || m.sender === "staff") continue;
    if (String(m.text || "").startsWith(CONTACT_MESSAGE_PREFIX)) return false;
  }
  return true;
}

// Enables the contact Send button: a phone-ish number (7 to 15 digits, only
// digits and + ( ) - . space) or a plausible email. The server accepts anything
// non-empty; this only stops obvious typos from being sent.
export function looksLikeContactInput(s: string): boolean {
  const v = String(s || "").trim();
  if (!v) return false;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return true;
  if (!/^\+?[\d\s().-]+$/.test(v)) return false;
  const digits = v.replace(/\D/g, "").length;
  return digits >= 7 && digits <= 15;
}

// Shown when the server could not verify the browser (HTTP 401). Visitors whose
// browser blocks verification are normally let through with tighter limits, so
// a 401 means that switch is off (or the check failed): never show "App Check".
export const VERIFY_FAILED_TEXT =
  "We couldn't verify your browser. Please reload the page, or message the branch on Messenger or call us.";
const BUSY_FALLBACK_TEXT = "Chat is busy right now. Please message the branch on Messenger or call us.";

// Friendly text for the statuses that mean "chat can't take this right now".
// 429 uses the server's own (already friendly) message. Anything else is null:
// the caller keeps its usual message.
export function chatErrorText(status: number, serverError?: string | null): string | null {
  if (status === 429) return (serverError && String(serverError).trim()) || BUSY_FALLBACK_TEXT;
  if (status === 401) return VERIFY_FAILED_TEXT;
  return null;
}

// Other ways to reach the branch, shown under those errors: Messenger (https
// links only) and the phone as a tel: link. Empty when neither is known.
export function branchContactLinks(
  loc: { fbPageLink?: string | null; phone?: string | null } | null | undefined,
): Array<{ label: string; href: string }> {
  const out: Array<{ label: string; href: string }> = [];
  const fb = loc && typeof loc.fbPageLink === "string" ? loc.fbPageLink.trim() : "";
  if (/^https:\/\/[^\s]+$/i.test(fb)) out.push({ label: "Message us on Messenger", href: fb });
  const phone = loc && typeof loc.phone === "string" ? loc.phone.trim() : "";
  const digits = phone.replace(/[^\d+]/g, "").replace(/(?!^)\+/g, "");
  if (/\d{7,}/.test(digits)) out.push({ label: `Call ${phone}`, href: `tel:${digits}` });
  return out;
}

// An Error that remembers the HTTP status, so the catch can pick the text.
function httpError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

function load(): Saved | null {
  return readChatState<Saved>(chatStorageKey());
}
function save(s: Saved | null) {
  writeChatState(chatStorageKey(), s);
}

function init() {
  const root = $("chat-root");
  const toggle = $("chat-toggle") as HTMLButtonElement | null;
  const panel = $("chat-panel");
  const iconOpen = $("chat-toggle-open");
  const iconClose = $("chat-toggle-close");
  const intro = $("chat-intro");
  const thread = $("chat-thread");
  const branchSel = $("chat-branch") as HTMLSelectElement | null;
  const nameInput = $("chat-name") as HTMLInputElement | null;
  const phoneInput = $("chat-phone") as HTMLInputElement | null;
  const introStatus = $("chat-intro-status");
  const startBtn = $("chat-start") as HTMLButtonElement | null;
  const messagesEl = $("chat-messages");
  const closedEl = $("chat-closed");
  const composerEl = $("chat-composer");
  const restartBtn = $("chat-restart") as HTMLButtonElement | null;
  const input = $("chat-input") as HTMLTextAreaElement | null;
  const sendBtn = $("chat-send") as HTMLButtonElement | null;
  if (!root || !toggle || !panel || !intro || !thread || !branchSel || !messagesEl || !input || !sendBtn) return;

  // AI-assistant extras. Bubbles go in #chat-bubbles; the typing row, the
  // contact box and the closed-hours line sit after them, in the same scroller.
  const bubblesEl = $("chat-bubbles") || messagesEl;
  const talkBtn = $("chat-talk") as HTMLButtonElement | null;
  const typingEl = $("chat-typing");
  const typingAvatarEl = $("chat-typing-avatar");
  const typingCaptionEl = $("chat-typing-caption");
  const typingSrEl = $("chat-typing-sr");
  const contactRow = $("chat-contact");
  const contactInput = $("chat-contact-input") as HTMLInputElement | null;
  const contactSendBtn = $("chat-contact-send") as HTMLButtonElement | null;
  const contactError = $("chat-contact-error");
  const contactThanks = $("chat-contact-thanks");
  const closedNote = $("chat-closed-note");
  const threadError = $("chat-thread-error");
  const aiIntro = $("chat-ai-intro");
  const noticeEl = $("chat-notice");

  const locations = new Map<string, Location>();
  const siteBranches = readEmbeddedBranches();
  const v2IntroNotice = $("chat-v2-notice");
  const v2ThreadNotice = $("chat-thread-v2-notice");
  const chatFields = Array.from(intro.querySelectorAll<HTMLElement>("[data-chat-field]"));
  let branchWired = true;
  let threadUnwired = false;
  let branchCheckSeq = 0;

  async function syncBranchWired() {
    const seq = ++branchCheckSeq;
    const storeId = branchSel!.value;
    if (!storeId) {
      branchWired = true;
      for (const el of chatFields) el.classList.remove("hidden");
      v2IntroNotice?.classList.add("hidden");
      syncAiIntro();
      return;
    }
    const branch = findBranchByV1Id(siteBranches, storeId);
    const wired = await isWired(branch ?? {}, "chat");
    if (seq !== branchCheckSeq) return;
    branchWired = wired;
    for (const el of chatFields) el.classList.toggle("hidden", !wired);
    if (wired) {
      v2IntroNotice?.classList.add("hidden");
      syncAiIntro();
    } else {
      aiIntro?.classList.add("hidden");
      renderUnwiredNotice(v2IntroNotice, "Call the branch", branch, locations.get(storeId)?.fbPageLink);
      v2IntroNotice?.classList.remove("hidden");
    }
  }

  async function checkThreadWired() {
    if (!current) {
      threadUnwired = false;
      v2ThreadNotice?.classList.add("hidden");
      return true;
    }
    const branch = findBranchByV1Id(siteBranches, current.storeId);
    const wired = await isWired(branch ?? {}, "chat");
    threadUnwired = !wired;
    if (!wired) {
      stopPolling();
      talkBtn?.classList.add("hidden");
      composerEl?.classList.add("hidden");
      closedEl?.classList.remove("hidden");
      renderUnwiredNotice(v2ThreadNotice, "Call the branch", branch, locations.get(current.storeId)?.fbPageLink);
      v2ThreadNotice?.classList.remove("hidden");
      return false;
    }
    v2ThreadNotice?.classList.add("hidden");
    return true;
  }
  let current: Saved | null = load();
  let cursor = 0;
  const seen = new Set<string>();
  const msgs: ChatMsg[] = [];
  let threadClosed = false;
  let noReplyAfterMs: number | null = current?.noReplyAfterMs ?? null;
  let contactBusy = false;
  let pendingEl: HTMLElement | null = null;
  let pendingText = "";
  let pollTimer: number | null = null;
  let locationsLoaded = false;
  let sending = false;
  let storeName = "SharEat";
  // Bubbles added after the first load slide in; the history drawn on open or
  // reload does not (no flash of motion, calm for screen readers). A brand-new
  // chat has no history, so it animates from the start.
  let animateNew = current === null;
  // The thinking bubble: one timer per stage change (never a ticking interval),
  // all cleared by clearTypingTimers().
  let typingTimers: number[] = [];
  let typingStartedAt = 0;
  let typingAi = false;

  function showIntroError(msg: string) {
    if (!introStatus) return;
    introStatus.textContent = msg;
    introStatus.classList.toggle("hidden", !msg);
  }

  // The intro step's status line is hidden once the thread is open, so send
  // errors go to the thread's own line when that is what the customer sees.
  // `links` (Messenger / phone of the branch) go under the text, built with
  // createElement + textContent only. Setting textContent clears old links.
  function showThreadError(msg: string, links: Array<{ label: string; href: string }> = []) {
    if (!threadError) return showIntroError(msg);
    threadError.textContent = msg;
    if (msg && links.length) {
      const row = document.createElement("span");
      row.className = "mt-1 flex flex-wrap gap-x-3 gap-y-1";
      for (const l of links) {
        const a = document.createElement("a");
        a.className = "font-semibold underline";
        a.setAttribute("href", l.href);
        if (l.href.startsWith("https:")) {
          a.setAttribute("target", "_blank");
          a.setAttribute("rel", "noopener noreferrer");
        }
        a.textContent = l.label;
        row.appendChild(a);
      }
      threadError.appendChild(row);
    }
    threadError.classList.toggle("hidden", !msg);
  }
  function showError(msg: string, links: Array<{ label: string; href: string }> = []) {
    if (thread!.classList.contains("hidden")) showIntroError(msg);
    else showThreadError(msg, links);
  }
  // Messenger / phone of the branch in play, for the "can't send" errors.
  function currentLinks() {
    const sid = current?.storeId || branchSel!.value;
    return branchContactLinks(sid ? locations.get(sid) : undefined);
  }
  function sendErrorText(e: any): string {
    // fetch() rejects with a TypeError when the network is down.
    return friendlyError(e, "Could not send your message. Please try again.");
  }
  // True while the thread line shows a poll's "couldn't verify" error, so the
  // next good poll can clear it.
  let pollErrorShown = false;

  function setNoReply(ms: number | null) {
    noReplyAfterMs = ms;
    if (current) {
      if (ms === null) delete current.noReplyAfterMs;
      else current.noReplyAfterMs = ms;
      save(current);
    }
  }

  async function fetchLocations(): Promise<Location[]> {
    const res = await publicFetch("/api/chat-locations");
    const json = await res.json();
    if (!res.ok || !json?.ok) throw new Error(json?.error || "Could not load branches");
    return json.locations || [];
  }

  async function loadLocations() {
    if (locationsLoaded || !branchSel) return;
    try {
      const list = await fetchLocations();
      branchSel.innerHTML = "";
      if (list.length === 0) {
        const o = document.createElement("option");
        o.value = ""; o.textContent = "Chat is unavailable right now";
        branchSel.appendChild(o);
        if (startBtn) startBtn.disabled = true;
      } else {
        const placeholder = document.createElement("option");
        placeholder.value = ""; placeholder.textContent = "Select a branch";
        branchSel.appendChild(placeholder);
        for (const loc of list) {
          locations.set(loc.storeId, loc);
          const o = document.createElement("option");
          o.value = loc.storeId;
          o.textContent = loc.open === false ? `${loc.displayName} (closed, assistant available)` : loc.displayName;
          branchSel.appendChild(o);
        }
      }
      locationsLoaded = true;
    } catch (e: any) {
      showIntroError(friendlyError(e, "Chat isn't loading right now. Please try again in a minute."));
      showFallbackContact("chat-fallback");
      startBtn?.classList.add("hidden");
    }
  }

  function renderBubble(m: ChatMsg, animate = false): HTMLElement {
    const wrap = document.createElement("div");
    const mine = m.sender === "customer";
    const label = mine ? null : senderLabel(m, storeName);
    // Porky sits beside AI bubbles only; human staff get the SharEat logo; customers get none.
    wrap.className = (mine ? "flex justify-end" : "flex items-end justify-start gap-2") + (animate ? " chat-pop" : "");
    if (label) wrap.appendChild(label.ai ? porkyAvatar() : staffAvatar());
    const b = document.createElement("div");
    b.className = mine
      ? "max-w-[80%] rounded-2xl rounded-br-sm border border-brand/15 bg-brand-wash px-3 py-2 text-sm text-ink"
      : "max-w-[80%] rounded-2xl rounded-bl-sm border border-line bg-white px-3 py-2 text-sm text-ink";
    // Replies show as the assistant or as the branch, never the individual staffer.
    if (label) {
      const who = document.createElement("div");
      who.className = "mb-0.5 flex items-center gap-1.5 text-[11px] font-semibold text-ink-soft";
      const name = document.createElement("span");
      name.textContent = label.name;
      who.appendChild(name);
      if (label.ai) {
        const pill = document.createElement("span");
        pill.className = "pill pill-sand px-1.5 py-0 text-[10px]";
        pill.textContent = "AI";
        who.appendChild(pill);
      }
      b.appendChild(who);
    }
    const txt = document.createElement("div");
    txt.textContent = m.text;
    b.appendChild(txt);
    wrap.appendChild(b);
    return wrap;
  }

  function scrollDown() {
    messagesEl!.scrollTop = messagesEl!.scrollHeight;
  }

  function bubble(m: ChatMsg) {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    if (m.createdAtMs > cursor) cursor = m.createdAtMs;
    msgs.push(m);
    // The real copy of what the customer just typed has arrived: drop the placeholder.
    // The placeholder already slid in, so its replacement stays still.
    const replacesPending = !!pendingEl && m.sender === "customer" && m.text === pendingText;
    if (replacesPending) clearPending();
    if (m.sender === "staff" && noReplyAfterMs !== null && m.createdAtMs > noReplyAfterMs) setNoReply(null);
    bubblesEl!.appendChild(renderBubble(m, animateNew && !replacesPending));
    scrollDown();
  }

  function clearPending() {
    pendingEl?.remove();
    pendingEl = null;
  }

  function isBranchClosed(): boolean {
    const sid = current?.storeId || branchSel!.value;
    const loc = sid ? locations.get(sid) : undefined;
    if (loc && typeof loc.open === "boolean") return loc.open === false;
    return current?.closed === true;
  }

  // The AI answers for the branch in play (the saved thread's, else the picked
  // one). Unknown (not loaded yet, not listed, no flag) counts as off.
  function aiOn(): boolean {
    const sid = current?.storeId || branchSel!.value;
    const loc = sid ? locations.get(sid) : undefined;
    return loc?.ai === true;
  }

  function syncAiIntro() {
    aiIntro?.classList.toggle("hidden", !aiOn());
  }

  function syncContactBtn() {
    if (contactSendBtn) contactSendBtn.disabled = contactBusy || !looksLikeContactInput(contactInput?.value || "");
  }

  // One place decides what the assistant extras show, from the messages we hold.
  function renderExtras() {
    const humanReplied = msgs.some((m) => m.sender === "staff" && m.byAi !== true);
    const ai = aiOn();
    noticeEl?.classList.toggle("hidden", !ai);
    syncAiIntro();
    talkBtn?.classList.toggle("hidden", !ai || humanReplied || threadClosed);
    const contactSent = current?.contactSent === true;
    const offer = !contactSent && shouldOfferContact(msgs, isBranchClosed());
    contactRow?.classList.toggle("hidden", !offer);
    contactThanks?.classList.toggle("hidden", !contactSent);
    closedNote?.classList.toggle("hidden", !(noReplyAfterMs !== null && isBranchClosed() && !humanReplied && !offer));
    scrollDown();
  }

  function setClosed(closed: boolean) {
    threadClosed = closed;
    closedEl?.classList.toggle("hidden", !closed);
    composerEl?.classList.toggle("hidden", closed);
  }

  async function poll() {
    if (!current || threadUnwired) return;
    try {
      const res = await appCheckedFetch("/api/chat-poll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storeId: current.storeId, threadId: current.threadId, afterMs: cursor }),
      }, CHAT_TOKEN_WAIT);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        // 401: the browser can't be verified and chat without it is switched
        // off. Say so (with other ways to reach the branch) instead of going quiet.
        if (res.status === 401) {
          pollErrorShown = true;
          // The branch's contact links come from the locations fetch that opened the
          // panel alongside this poll; wait for it so the links are never missing.
          await locationsReady;
          showThreadError(VERIFY_FAILED_TEXT, currentLinks());
        }
        return;
      }
      if (pollErrorShown) {
        pollErrorShown = false;
        showThreadError("");
      }
      if (json.storeName) storeName = json.storeName;
      for (const m of (json.messages as ChatMsg[]) || []) bubble(m);
      // The history is on screen now; everything from here on is new.
      animateNew = true;
      setClosed(json.status === "closed");
      renderExtras();
    } catch {}
  }

  function startPolling() {
    if (pollTimer != null) return;
    void poll();
    pollTimer = window.setInterval(poll, POLL_MS);
  }
  function stopPolling() {
    if (pollTimer != null) { clearInterval(pollTimer); pollTimer = null; }
  }

  // --- thinking bubble ---------------------------------------------------
  function clearTypingTimers() {
    for (const t of typingTimers) window.clearTimeout(t);
    typingTimers = [];
  }
  function paintTyping(stage: TypingStage) {
    const text = typingCaption(stage, typingAi);
    if (typingCaptionEl) typingCaptionEl.textContent = text;
    // The live region only gets new text on a stage change, so it is read then, not every second.
    if (typingSrEl && typingSrEl.textContent !== text) typingSrEl.textContent = text;
  }
  // (Re)start the stage timers from typingStartedAt: also used when the panel is
  // reopened mid-wait, so the caption matches the time really spent waiting.
  function runTyping() {
    clearTypingTimers();
    const elapsed = Math.max(0, Date.now() - typingStartedAt);
    paintTyping(typingStage(elapsed));
    for (const boundary of TYPING_STAGE_MS) {
      if (boundary > elapsed) {
        typingTimers.push(window.setTimeout(() => paintTyping(typingStage(boundary)), boundary - elapsed));
      }
    }
  }
  function startTyping() {
    typingStartedAt = Date.now();
    typingAi = aiOn();
    // Porky only for a branch with the assistant on; otherwise a plain bubble.
    if (typingAvatarEl) {
      typingAvatarEl.textContent = "";
      if (typingAi) typingAvatarEl.appendChild(porkyAvatar());
    }
    typingEl?.classList.remove("hidden");
    runTyping();
  }
  function stopTyping() {
    clearTypingTimers();
    typingEl?.classList.add("hidden");
    if (typingAvatarEl) typingAvatarEl.textContent = "";
  }

  // Resuming a thread skips the branch picker, so ask again whether the branch
  // is open now. Quiet on failure: the saved `closed` flag stands in.
  let locationsReady: Promise<void> = Promise.resolve();
  function refreshLocations(): Promise<void> {
    locationsReady = loadLocationsInto();
    return locationsReady;
  }
  async function loadLocationsInto() {
    try {
      const list = await fetchLocations();
      for (const loc of list) locations.set(loc.storeId, loc);
      const loc = current ? locations.get(current.storeId) : undefined;
      if (current && loc && typeof loc.open === "boolean" && current.closed !== (loc.open === false)) {
        current.closed = loc.open === false;
        save(current);
      }
      renderExtras();
    } catch {}
  }

  function goThread() {
    intro!.classList.add("hidden");
    thread!.classList.remove("hidden");
  }
  function goIntro() {
    thread!.classList.add("hidden");
    intro!.classList.remove("hidden");
  }

  function setBusy(busy: boolean) {
    sending = busy;
    sendBtn!.disabled = busy;
    if (talkBtn) talkBtn.disabled = busy;
    if (busy) {
      startTyping();
      scrollDown();
    } else {
      stopTyping();
    }
  }

  // `override` is the "Talk to a person" text; otherwise this sends the composer.
  async function send(override?: string) {
    if (sending || !branchWired || threadUnwired) return;
    const fromComposer = override === undefined;
    const text = (fromComposer ? input!.value : override).trim();
    if (!text) return;
    const storeId = current?.storeId || branchSel!.value;
    if (!storeId) return showError("Please choose a branch.");
    if (!(await isWired(findBranchByV1Id(siteBranches, storeId) ?? {}, "chat"))) {
      if (current) await checkThreadWired();
      else await syncBranchWired();
      return;
    }
    setBusy(true);
    showThreadError("");
    setNoReply(null);
    renderExtras();
    // Show what was just typed straight away: the assistant can take seconds.
    if (fromComposer) input!.value = "";
    pendingText = text;
    pendingEl = renderBubble({ id: "pending", sender: "customer", text, createdAtMs: 0 }, true);
    bubblesEl!.appendChild(pendingEl);
    scrollDown();
    try {
      const res = await appCheckedFetch("/api/chat-send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storeId,
          threadId: current?.threadId ?? null,
          customerName: current?.customerName || (nameInput?.value.trim() || ""),
          phone: current?.phone ?? (phoneInput?.value.trim() || null),
          text,
        }),
      }, CHAT_TOKEN_WAIT);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) throw httpError(res.status, json?.error || "Could not send.");
      if (!current) {
        current = {
          storeId,
          threadId: json.threadId,
          customerName: nameInput?.value.trim() || "Website visitor",
          phone: phoneInput?.value.trim() || null,
          closed: isBranchClosed(),
        };
        save(current);
      }
      // The reply (if any) is drawn by the poll below, the single renderer of
      // every message, so a bubble can never appear twice. json.ai only tells
      // us whether to show the closed-hours line.
      const noAi = !json.ai || json.ai.kind === "skipped";
      stopTyping();
      startPolling();
      await poll();
      // Anchor to the newest message we hold: only a reply after it clears the line.
      if (noAi && isBranchClosed()) setNoReply(cursor);
    } catch (e: any) {
      // Give the text back. If the customer already typed something new while
      // this was in flight, keep both: the failed text goes after it.
      if (fromComposer) input!.value = input!.value ? `${input!.value}
${text}` : text;
      // 429 (busy / limits) and 401 (browser not verified): friendly text plus
      // the branch's Messenger and phone. Everything else: the usual message.
      const friendly = typeof e?.status === "number" ? chatErrorText(e.status, e.message) : null;
      if (friendly) showError(friendly, currentLinks());
      else showError(sendErrorText(e));
    } finally {
      clearPending();
      setBusy(false);
      renderExtras();
      if (document.activeElement !== contactInput) input!.focus();
    }
  }

  async function sendContact() {
    if (!current || contactBusy) return;
    const contact = contactInput?.value.trim() || "";
    if (!looksLikeContactInput(contact)) return;
    contactBusy = true;
    syncContactBtn();
    contactError?.classList.add("hidden");
    try {
      const res = await appCheckedFetch("/api/chat-contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storeId: current.storeId, threadId: current.threadId, contact }),
      }, CHAT_TOKEN_WAIT);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok)
        throw httpError(res.status, json?.error || "Could not save your contact info. Please try again.");
      current.contactSent = true;
      save(current);
      if (contactInput) contactInput.value = "";
      renderExtras();
      input!.focus();
      // The server posted it as a customer message; the poll draws it once.
      void poll();
    } catch (e: any) {
      if (contactError) {
        contactError.textContent =
          (typeof e?.status === "number" && chatErrorText(e.status, e.message)) ||
          friendlyError(e, "Could not save your contact info. Please try again.");
        contactError.classList.remove("hidden");
      }
    } finally {
      contactBusy = false;
      syncContactBtn();
    }
  }

  // --- "message us" invite -------------------------------------------------
  const invite = $("chat-invite");
  const inviteOpenBtn = $("chat-invite-open") as HTMLButtonElement | null;
  const inviteCloseBtn = $("chat-invite-close") as HTMLButtonElement | null;
  let inviteTimer: number | null = null;
  let inviteDone = false;

  function hideInvite(remember = false) {
    if (inviteTimer != null) { clearTimeout(inviteTimer); inviteTimer = null; }
    inviteDone = true;
    if (remember) { try { localStorage.setItem(INVITE_KEY, "1"); } catch {} }
    if (!invite || invite.classList.contains("hidden")) return;
    invite.classList.add("opacity-0", "translate-x-2");
    window.setTimeout(() => invite.classList.add("hidden"), 300);
  }

  function scheduleInvite() {
    if (!invite || inviteDone) return;
    // Nothing to invite: the visitor is already mid-conversation, has waved it
    // off before, or the page carries its own order-bound chat (/shop/order) —
    // one invitation per page, and never a second one over an open thread.
    if (current) return;
    if (document.getElementById("order-chat-root")) return;
    try { if (localStorage.getItem(INVITE_KEY)) return; } catch {}
    inviteTimer = window.setTimeout(() => {
      inviteTimer = null;
      if (inviteDone || current || !panel!.classList.contains("hidden")) return;
      invite.classList.remove("hidden");
      // Force a synchronous style flush so the transition has a start frame.
      // Deliberately not requestAnimationFrame — rAF callbacks don't run at all
      // while the tab is hidden, and setTimeout still does, so the reveal would
      // be left queued behind a refocus. This has no such dependency.
      void invite.offsetWidth;
      // Seen once is enough: it fades out on its own so it never sits over the page text.
      window.setTimeout(() => { if (!inviteDone && panel!.classList.contains("hidden")) hideInvite(true); }, 9000);
      invite.classList.remove("opacity-0", "translate-x-2");
    }, INVITE_DELAY_MS);
  }

  inviteOpenBtn?.addEventListener("click", () => openPanel());
  inviteCloseBtn?.addEventListener("click", () => hideInvite(true));

  function openPanel() {
    hideInvite();
    panel!.classList.remove("hidden");
    iconOpen?.classList.add("hidden");
    iconClose?.classList.remove("hidden");
    toggle!.setAttribute("aria-expanded", "true");
    if (sending) runTyping();
    if (current) {
      goThread();
      void checkThreadWired().then((wired) => {
        if (wired) {
          startPolling();
          void refreshLocations();
        }
      });
    } else {
      goIntro();
      void loadLocations();
      try { getAppCheckInstance(); } catch {}
    }
  }
  function closePanel() {
    panel!.classList.add("hidden");
    iconClose?.classList.add("hidden");
    iconOpen?.classList.remove("hidden");
    toggle!.setAttribute("aria-expanded", "false");
    stopPolling();
    clearTypingTimers();
  }
  // Escape closes the panel and hands focus back to the launcher.
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel!.classList.contains("hidden")) {
      closePanel();
      toggle!.focus();
    }
  });

  toggle.addEventListener("click", () => {
    if (panel!.classList.contains("hidden")) openPanel();
    else closePanel();
  });

  startBtn?.addEventListener("click", () => {
    if (!branchWired) return;
    const storeId = branchSel!.value;
    const name = nameInput?.value.trim() || "";
    if (!storeId) return showIntroError("Please choose a branch.");
    if (name.length < 1) return showIntroError("Please enter your name.");
    showIntroError("");
    goThread();
    renderExtras();
    input!.focus();
  });
  branchSel.addEventListener("change", () => void syncBranchWired());

  sendBtn.addEventListener("click", () => void send());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); }
  });
  input.addEventListener("input", () => showThreadError(""));
  talkBtn?.addEventListener("click", () => void send(TALK_TO_PERSON_TEXT));
  contactSendBtn?.addEventListener("click", () => void sendContact());
  contactInput?.addEventListener("input", syncContactBtn);
  contactInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); void sendContact(); }
  });
  restartBtn?.addEventListener("click", () => {
    save(null);
    current = null;
    cursor = 0;
    seen.clear();
    msgs.length = 0;
    animateNew = true; // a new chat has no history to hold still
    noReplyAfterMs = null;
    showThreadError("");
    clearPending();
    bubblesEl!.innerHTML = "";
    setClosed(false);
    threadUnwired = false;
    v2ThreadNotice?.classList.add("hidden");
    renderExtras();
    goIntro();
    void loadLocations();
  });

  // Don't poll while the tab is backgrounded; resume when it's visible again.
  document.addEventListener("visibilitychange", () => {
    const panelOpen = !panel!.classList.contains("hidden");
    if (!panelOpen || !current) return;
    if (document.hidden) stopPolling();
    else startPolling();
  });

  scheduleInvite();
}

// ---------------------------------------------------------------------------
// Order-bound chat (mounted on /shop/order).
//
// Same transport and the same 3.5s poll, but the credential is different: every
// send and poll carries the order's publicToken, not a bearer threadId. It is
// therefore independent of PUBLIC_CHAT_ENABLED, acceptsWebsiteChat and
// reservationLocations — a customer who has already ordered can always reach
// the cashier to arrange GCash.
// ---------------------------------------------------------------------------
function initOrderChat() {
  const root = $("order-chat-root");
  const messagesEl = $("order-chat-messages");
  const input = $("order-chat-input") as HTMLTextAreaElement | null;
  const sendBtn = $("order-chat-send") as HTMLButtonElement | null;
  if (!root || !messagesEl || !input || !sendBtn) return;

  const statusEl = $("order-chat-status");
  const closedEl = $("order-chat-closed");
  const composerEl = $("order-chat-composer");
  const storeNameEl = $("order-chat-store");

  const params = new URLSearchParams(location.search);
  const orderId = params.get("orderId") || "";
  const token = params.get("token") || "";
  const storeIdParam = params.get("storeId") || "";
  // v2 orders have no order chat yet: hide the box and start none of its calls.
  if (isV2StoreId(storeIdParam)) {
    root.classList.add("hidden");
    document.getElementById("order-chat-v2-note")?.classList.remove("hidden");
    return;
  }
  // Without an order reference there is nothing to bind to — hide rather than
  // show a chat that cannot send.
  if (!orderId || !token) {
    root.classList.add("hidden");
    return;
  }

  const key = chatStorageKey(orderId);
  let current: SavedOrder | null = readChatState<SavedOrder>(key);
  let cursor = 0;
  const seen = new Set<string>();
  let pollTimer: number | null = null;
  let sending = false;
  let storeName = "SharEat";

  function showError(msg: string) {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.classList.toggle("hidden", !msg);
  }

  function setStoreName(name: string | null) {
    if (!name) return;
    storeName = name;
    if (storeNameEl) storeNameEl.textContent = name;
  }

  function bubble(m: ChatMsg) {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    if (m.createdAtMs > cursor) cursor = m.createdAtMs;
    const wrap = document.createElement("div");
    const mine = m.sender === "customer";
    wrap.className = mine ? "flex justify-end" : "flex justify-start";
    const b = document.createElement("div");
    b.className = mine
      ? "max-w-[80%] rounded-2xl rounded-br-sm border border-brand/15 bg-brand-wash px-3 py-2 text-sm text-ink"
      : "max-w-[80%] rounded-2xl rounded-bl-sm border border-line bg-white px-3 py-2 text-sm text-ink";
    if (!mine) {
      const who = document.createElement("div");
      who.className = "text-[11px] font-semibold text-ink-soft mb-0.5";
      who.textContent = storeName;
      b.appendChild(who);
    }
    const txt = document.createElement("div");
    txt.textContent = m.text;
    b.appendChild(txt);
    wrap.appendChild(b);
    messagesEl!.appendChild(wrap);
    messagesEl!.scrollTop = messagesEl!.scrollHeight;
  }

  function setClosed(closed: boolean) {
    closedEl?.classList.toggle("hidden", !closed);
    composerEl?.classList.toggle("hidden", closed);
  }

  // Every call carries orderId + token: the server re-checks the token on each
  // one, so this is the credential, not a session.
  function orderRef() {
    return { storeId: current?.storeId || storeIdParam, orderId, token };
  }

  async function poll() {
    try {
      const res = await appCheckedFetch("/api/chat-poll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...orderRef(), afterMs: cursor }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) return;
      setStoreName(json.storeName || null);
      for (const m of (json.messages as ChatMsg[]) || []) bubble(m);
      setClosed(json.status === "closed");
    } catch {}
  }

  function startPolling() {
    if (pollTimer != null) return;
    void poll();
    pollTimer = window.setInterval(poll, POLL_MS);
  }
  function stopPolling() {
    if (pollTimer != null) { clearInterval(pollTimer); pollTimer = null; }
  }

  async function send() {
    if (sending) return;
    const text = input!.value.trim();
    if (!text) return;
    sending = true;
    sendBtn!.disabled = true;
    showError("");
    try {
      const res = await appCheckedFetch("/api/chat-send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...orderRef(), text }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) throw new Error(json?.error || "Could not send. Please try again.");
      input!.value = "";
      current = {
        storeId: json.storeId || current?.storeId || storeIdParam,
        threadId: json.threadId,
        orderId,
        token,
        customerName: current?.customerName || "",
        phone: current?.phone ?? null,
      };
      writeChatState(key, current);
      startPolling();
      void poll();
    } catch (e: any) {
      showError(e?.message || "Could not send your message.");
    } finally {
      sending = false;
      sendBtn!.disabled = false;
    }
  }

  // Resolve-or-create the thread for this order. Idempotent server-side, so a
  // refresh (or two tabs) still yields exactly one thread.
  async function resolveThread() {
    try {
      const res = await appCheckedFetch("/api/chat-resolve-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(orderRef()),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) return;
      current = {
        storeId: json.storeId || storeIdParam,
        threadId: json.threadId,
        orderId,
        token,
        customerName: current?.customerName || "",
        phone: current?.phone ?? null,
      };
      writeChatState(key, current);
      setStoreName(json.storeName || null);
      setClosed(json.status === "closed");
    } catch {}
  }

  sendBtn.addEventListener("click", () => void send());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopPolling();
    else startPolling();
  });

  try { getAppCheckInstance(); } catch {}
  void resolveThread().then(startPolling);
}

function boot() {
  init();
  initOrderChat();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();
