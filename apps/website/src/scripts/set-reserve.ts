// Set reservation form: pick sets, verify the phone (same OTP as the shop), submit to /api/reserve-set.
// The server re-validates and prices everything; the totals shown here are for the customer's eyes only.

import { appCheckedFetch } from "../lib/firebase-client";
import { friendlyError } from "../lib/friendly-error";
import { isWired } from "../lib/site-api";
import { findBranchBySlug, readEmbeddedBranches, renderUnwiredNotice } from "../lib/site-branches";
import { peso } from "../lib/ui";
import {
  EARLY_BIRD_TEXT,
  MAX_QTY,
  OTP_RESEND_COOLDOWN_MS,
  formatCountdown,
  isCompletePhone,
  isGlobeOrDito,
  normalizePhone,
  SET_BRANCHES,
  computeTotals,
  reservationsOpen,
  type SetBranch,
  type SetItem,
} from "../lib/set-reserve";

type SetInfo = { set: number; name: string; pax: string; price: number };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const form = $("sr-form") as HTMLFormElement | null;

if (form) {
  const setInfos: SetInfo[] = JSON.parse(form.dataset.sets || "[]");
  const branches = readEmbeddedBranches();
  const v2Notice = $("sr-v2-notice");
  const srFields = Array.from(form.querySelectorAll<HTMLElement>("[data-sr-field]"));
  let branchWired = true;
  let branchCheckSeq = 0;

  async function syncBranchWired() {
    const seq = ++branchCheckSeq;
    const slug = branchSlug();
    if (!slug) {
      branchWired = true;
      for (const el of srFields) {
        if (el.id === "sr-delivery-fields") el.classList.toggle("hidden", fulfillment() !== "delivery");
        else el.classList.remove("hidden");
      }
      v2Notice?.classList.add("hidden");
      updateSubmit();
      return;
    }
    const branch = findBranchBySlug(branches, slug);
    const wired = await isWired(branch ?? {}, "reserve");
    if (seq !== branchCheckSeq) return;
    branchWired = wired;
    for (const el of srFields) {
      if (!wired) el.classList.add("hidden");
      else if (el.id === "sr-delivery-fields") el.classList.toggle("hidden", fulfillment() !== "delivery");
      else el.classList.remove("hidden");
    }
    if (wired) {
      v2Notice?.classList.add("hidden");
    } else {
      renderUnwiredNotice(v2Notice, "Call the branch to book", branch);
      v2Notice?.classList.remove("hidden");
    }
    updateSubmit();
  }
  const qty: Record<number, number> = {};
  let channel: "sms" | "email" = "sms";
  let otpId = "";
  let checkoutToken = "";
  let verifiedDest = "";
  let submitting = false;

  const status = $("sr-status")!;
  const setStatus = (msg: string, kind: "info" | "error" | "success" = "info") => {
    status.textContent = msg;
    status.dataset.kind = kind;
    status.classList.toggle("hidden", !msg);
    // The message sits at the top of the form; without this a failure next to the Send code
    // button looked like "nothing happened" (found in the end-to-end test).
    if (msg && kind !== "info") status.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  // OTP messages (sent / wrong code / errors) show directly under the Send code button, where the customer is looking.
  const verifyStatus = $("sr-verify-status")!;
  const setVerifyStatus = (msg: string, kind: "info" | "error" | "success" = "info") => {
    verifyStatus.textContent = msg;
    verifyStatus.dataset.kind = kind;
    verifyStatus.classList.toggle("hidden", !msg);
    if (msg) verifyStatus.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const val = (id: string) => ($(id) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value;
  const radio = (name: string) => (form.querySelector(`input[name="${name}"]:checked`) as HTMLInputElement | null)?.value;
  const branchSlug = () => val("sr-branch") as SetBranch | "";
  const fulfillment = () => (radio("sr-fulfillment") === "delivery" ? "delivery" : "pickup") as "pickup" | "delivery";
  const items = (): SetItem[] => Object.entries(qty).filter(([, q]) => q > 0).map(([s, q]) => ({ set: Number(s), qty: q }));

  function renderSets() {
    const slug = branchSlug();
    const box = $("sr-sets")!;
    if (!slug) {
      box.innerHTML = '<p class="text-sm text-ink-soft">Choose a branch to see its sets.</p>';
      return;
    }
    const offered = SET_BRANCHES[slug].sets as readonly number[];
    for (const k of Object.keys(qty)) if (!offered.includes(Number(k))) delete qty[Number(k)];
    box.innerHTML = setInfos
      .filter((s) => offered.includes(s.set))
      .map(
        (s) => `<div class="flex items-center justify-between gap-3 rounded-xl border border-line bg-white p-3" data-set="${s.set}">
          <div class="min-w-0">
            <p class="font-semibold text-ink">${s.name} <span class="price text-brand">₱${peso(s.price)}</span></p>
            <p class="text-xs text-ink-soft">${s.pax} · ${EARLY_BIRD_TEXT[s.set]}</p>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <button type="button" data-step="-1" aria-label="Fewer ${s.name}" class="flex h-11 w-11 items-center justify-center rounded-full border border-line text-xl">−</button>
            <span data-qty class="w-6 text-center font-semibold tabular-nums">${qty[s.set] || 0}</span>
            <button type="button" data-step="1" aria-label="More ${s.name}" class="flex h-11 w-11 items-center justify-center rounded-full border border-line text-xl">+</button>
          </div>
        </div>`,
      )
      .join("");
  }

  function renderSummary() {
    const slug = branchSlug();
    const list = items();
    const t = computeTotals(list, fulfillment(), radio("sr-intown") !== "no");
    const rows = list.map((i) => {
      const s = setInfos.find((x) => x.set === i.set)!;
      return `<div class="flex justify-between"><span>${i.qty} × ${s.name}</span><span>₱${peso(s.price * i.qty)}</span></div>`;
    });
    let delivery = "";
    if (fulfillment() === "delivery" && list.length) {
      delivery = t.freeDelivery
        ? '<div class="flex justify-between text-open"><span>Delivery</span><span>Free</span></div>'
        : '<div class="flex justify-between"><span>Delivery fee</span><span>₱100–₱200, by distance</span></div>';
    }
    $("sr-summary")!.innerHTML = list.length
      ? `${rows.join("")}${delivery}<div class="flex justify-between border-t border-line pt-2 text-base font-semibold"><span>Total</span><span>₱${peso(t.subtotal)}${t.feeTbd ? " + delivery fee" : ""}</span></div>
         <p class="pt-1 text-xs text-ink-soft">Pay at least 50% (₱${peso(Math.ceil(t.subtotal / 2))}) by GCash, Maya or bank transfer to confirm. The branch will call you.${slug ? "" : ""}</p>`
      : '<p class="text-ink-soft">Pick at least one set to see your total.</p>';
  }

  function updateSubmit() {
    const ok = branchWired && !!checkoutToken && isCompletePhone(val("sr-phone")) && items().length > 0 && !!branchSlug() && !!val("sr-date") && !!val("sr-hour") && !!val("sr-name").trim() && ($("sr-consent") as HTMLInputElement).checked && !submitting;
    ($("sr-submit") as HTMLButtonElement).disabled = !ok;
  }

  function refresh() {
    renderSummary();
    updateSubmit();
  }

  function updateTown() {
    const slug = branchSlug();
    const town = slug ? SET_BRANCHES[slug].town : "the city";
    $("sr-intown-yes")!.textContent = `Within ${town}`;
    $("sr-intown-no")!.textContent = `Outside ${town}`;
  }

  // --- phone / email verification (same endpoints as the shop checkout) ---
  // Red bar that drains while a new code cannot be requested yet (the server enforces the same wait).
  let cooldownTimer: ReturnType<typeof setInterval> | undefined;
  function stopCooldown() {
    if (cooldownTimer) clearInterval(cooldownTimer);
    cooldownTimer = undefined;
    $("sr-cooldown")!.classList.add("hidden");
    $("sr-cooldown-label")!.classList.add("hidden");
  }
  function startCooldown(totalMs: number) {
    const btn = $("sr-send-code") as HTMLButtonElement;
    const bar = $("sr-cooldown-bar")!;
    const label = $("sr-cooldown-label")!;
    const endAt = Date.now() + totalMs;
    $("sr-cooldown")!.classList.remove("hidden");
    label.classList.remove("hidden");
    btn.disabled = true;
    if (cooldownTimer) clearInterval(cooldownTimer);
    const tick = () => {
      const left = endAt - Date.now();
      if (left <= 0) {
        stopCooldown();
        btn.disabled = false;
        btn.textContent = "Send a new code";
        return;
      }
      bar.style.width = `${Math.max(0, Math.min(100, (left / totalMs) * 100))}%`;
      btn.textContent = `New code in ${formatCountdown(left)}`;
      label.textContent = `Didn't get it? You can ask for a new code in ${formatCountdown(left)}.`;
    };
    tick();
    cooldownTimer = setInterval(tick, 250);
  }

  async function sendCode() {
    if (!branchWired) return;
    const payload: Record<string, string> = { channel };
    if (channel === "sms") {
      if (!isCompletePhone(val("sr-phone"))) return setVerifyStatus("Enter a valid mobile number (e.g. 09xx xxx xxxx).", "error");
      if (!isGlobeOrDito(val("sr-phone"))) {
        return setVerifyStatus("Texted codes only work for Globe and DITO numbers. Please verify by email instead: tap \"Verify by email\" above.", "error");
      }
      payload.phone = val("sr-phone");
    } else {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(val("sr-email"))) return setVerifyStatus("Enter a valid email address.", "error");
      if (!isCompletePhone(val("sr-phone"))) return setVerifyStatus("Enter your mobile number above too. We always need it so staff can confirm your order and the rider can reach you.", "error");
      payload.email = val("sr-email");
    }
    if (val("sr-name").trim()) payload.name = val("sr-name").trim();
    setVerifyStatus("Sending your code…");
    try {
      const res = await appCheckedFetch("/api/storefront-otp-send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await res.json().catch(() => ({}));
      if (res.status === 429 && typeof data.retryAfterMs === "number") startCooldown(data.retryAfterMs);
      if (!res.ok || !data.ok) throw new Error(data.error || `Failed (${res.status})`);
      otpId = data.otpId;
      startCooldown(typeof data.resendCooldownMs === "number" ? data.resendCooldownMs : OTP_RESEND_COOLDOWN_MS);
      $("sr-otp-block")!.classList.remove("hidden");
      $("sr-otp-block")!.classList.add("flex");
      setVerifyStatus("We sent you a 6-digit code.", "success");
    } catch (e) {
      setVerifyStatus(friendlyError(e, "Could not send the code."), "error");
    }
  }

  async function verifyCode() {
    if (!branchWired) return;
    const code = val("sr-otp").trim();
    if (!code) return setVerifyStatus("Enter the 6-digit code.", "error");
    setVerifyStatus("Verifying…");
    try {
      const payload: Record<string, string> = { channel, otpId, code };
      if (channel === "sms") payload.phone = val("sr-phone");
      else payload.email = val("sr-email");
      const res = await appCheckedFetch("/api/storefront-otp-verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || `Failed (${res.status})`);
      checkoutToken = data.checkoutToken;
      verifiedDest = data.dest;
      $("sr-otp-block")!.classList.add("hidden");
      $("sr-send-row")!.classList.add("hidden");
      stopCooldown();
      $("sr-channel-toggle")!.classList.add("hidden");
      const v = $("sr-verified")!;
      v.textContent = `✓ Verified: ${verifiedDest}`;
      v.classList.remove("hidden");
      setVerifyStatus("");
      updateSubmit();
    } catch (e) {
      setVerifyStatus(friendlyError(e, "Could not verify the code."), "error");
    }
  }

  function toggleChannel() {
    channel = channel === "sms" ? "email" : "sms";
    $("sr-email-wrap")!.classList.toggle("hidden", channel === "sms");
    $("sr-verify-label")!.textContent = channel === "sms" ? "Verify your mobile number" : "Verify your email";
    $("sr-channel-toggle")!.textContent = channel === "sms" ? "Not Globe or DITO? Verify by email" : "Verify by text instead (Globe or DITO only)";
    setVerifyStatus("");
    $("sr-otp-block")!.classList.add("hidden");
    otpId = "";
    // A different contact is a different destination, so the wait starts over.
    stopCooldown();
    const btn = $("sr-send-code") as HTMLButtonElement;
    btn.disabled = false;
    btn.textContent = "Send code";
  }

  async function submit(e: Event) {
    e.preventDefault();
    if (submitting) return;
    const slug = branchSlug();
    if (slug && !(await isWired(findBranchBySlug(branches, slug) ?? {}, "reserve"))) {
      await syncBranchWired();
      return;
    }
    if (!reservationsOpen(Date.now())) return setStatus("Early-bird reservations closed on 15 December.", "error");
    submitting = true;
    updateSubmit();
    setStatus("Sending your reservation…");
    try {
      const body = {
        checkoutToken,
        branch: branchSlug(),
        items: items(),
        fulfillment: fulfillment(),
        inTown: radio("sr-intown") !== "no",
        date: val("sr-date"),
        hour: Number(val("sr-hour")),
        name: val("sr-name").trim(),
        phone: normalizePhone(val("sr-phone")),
        email: channel === "email" ? val("sr-email") : undefined,
        address: val("sr-address").trim(),
        notes: val("sr-notes").trim(),
      };
      const res = await appCheckedFetch("/api/reserve-set", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || `Failed (${res.status})`);
      setStatus("");
      $("sr-ref")!.textContent = String(data.reference || "").toUpperCase();
      form.classList.add("hidden");
      $("sr-success")!.classList.remove("hidden");
      $("sr-success")!.scrollIntoView({ block: "center", behavior: "smooth" });
    } catch (err) {
      setStatus(friendlyError(err, "Could not send your reservation. Please try again or call the branch."), "error");
    } finally {
      submitting = false;
      updateSubmit();
    }
  }

  // --- wiring ---
  $("sr-sets")!.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest("button[data-step]") as HTMLButtonElement | null;
    const row = btn?.closest("[data-set]") as HTMLElement | null;
    if (!btn || !row) return;
    const set = Number(row.dataset.set);
    qty[set] = Math.max(0, Math.min(MAX_QTY, (qty[set] || 0) + Number(btn.dataset.step)));
    row.querySelector("[data-qty]")!.textContent = String(qty[set]);
    refresh();
  });
  $("sr-branch")!.addEventListener("change", () => { renderSets(); updateTown(); refresh(); void syncBranchWired(); });
  form.querySelectorAll('input[name="sr-fulfillment"]').forEach((r) =>
    r.addEventListener("change", () => { $("sr-delivery-fields")!.classList.toggle("hidden", fulfillment() !== "delivery"); refresh(); }),
  );
  form.querySelectorAll('input[name="sr-intown"]').forEach((r) => r.addEventListener("change", refresh));
  ["sr-date", "sr-hour", "sr-name", "sr-consent"].forEach((id) => $(id)!.addEventListener("input", updateSubmit));
  // A texted code verifies one specific number; if the number is edited afterwards, verify again.
  $("sr-phone")!.addEventListener("input", () => {
    if (checkoutToken && channel === "sms" && normalizePhone(verifiedDest) !== normalizePhone(val("sr-phone"))) {
      checkoutToken = "";
      verifiedDest = "";
      otpId = "";
      $("sr-verified")!.classList.add("hidden");
      $("sr-send-row")!.classList.remove("hidden");
      $("sr-channel-toggle")!.classList.remove("hidden");
      $("sr-otp-block")!.classList.add("hidden");
      setVerifyStatus("You changed your number, so please verify it again.", "info");
    }
    updateSubmit();
  });
  $("sr-send-code")!.addEventListener("click", sendCode);
  $("sr-verify-code")!.addEventListener("click", verifyCode);
  $("sr-channel-toggle")!.addEventListener("click", toggleChannel);
  form.addEventListener("submit", submit);

  // "Reserve" buttons on the set cards: preselect one of that set and jump to the form.
  document.querySelectorAll<HTMLElement>("[data-reserve-set]").forEach((b) =>
    b.addEventListener("click", () => {
      const set = Number(b.dataset.reserveSet);
      if (branchSlug() && (SET_BRANCHES[branchSlug() as SetBranch].sets as readonly number[]).includes(set)) {
        qty[set] = Math.max(1, qty[set] || 0);
        renderSets();
        refresh();
      } else {
        qty[set] = Math.max(1, qty[set] || 0); // kept; applied once a branch that offers it is chosen
      }
    }),
  );

  renderSets();
  refresh();
}
