// Reserve page behaviour: load bookable branches, submit a reservation, and on
// success surface the branch's Facebook Messenger link so the customer can keep
// chatting with us.

import { appCheckedFetch, getAppCheckInstance, publicFetch } from "../lib/firebase-client";
import { friendlyError, showFallbackContact } from "../lib/friendly-error";
import { isWired } from "../lib/site-api";
import { findBranchByV1Id, readEmbeddedBranches, renderUnwiredNotice } from "../lib/site-branches";

type ReservationSchedule = { days: number[]; fromTime: string; toTime: string };
type Location = { storeId: string; displayName: string; fbPageLink: string | null; schedule: ReservationSchedule | null };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function hasSchedule(s: ReservationSchedule | null): s is ReservationSchedule {
  return !!s && Array.isArray(s.days) && s.days.length > 0 && !!s.fromTime && !!s.toTime;
}

function describeSchedule(s: ReservationSchedule | null): string {
  if (!hasSchedule(s)) return "";
  const days = s.days.slice().sort((a, b) => a - b).map((d) => DAY_LABELS[d] ?? "").join(", ");
  return `Open for booking: ${days} · ${s.fromTime}–${s.toTime}`;
}

// Normalise a typed phone to PH local digits ("+63 9.." / "63 9.." → "09..").
function normalizePhone(raw: string): string {
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("63")) d = "0" + d.slice(2);
  return d;
}
// A complete PH mobile number: 11 digits starting "09".
function isCompletePhone(raw: string): boolean {
  return /^09\d{9}$/.test(normalizePhone(raw));
}

function scheduleError(s: ReservationSchedule | null, ms: number): string | null {
  if (!hasSchedule(s)) return null;
  const d = new Date(ms);
  const minutes = d.getHours() * 60 + d.getMinutes();
  const toMin = (hhmm: string) => {
    const [h, m] = hhmm.split(":").map(Number);
    return (h || 0) * 60 + (m || 0);
  };
  if (!s.days.includes(d.getDay())) return "Sorry, this branch isn't accepting reservations on that day. Please pick another day.";
  if (minutes < toMin(s.fromTime) || minutes > toMin(s.toTime)) return `Please choose a time between ${s.fromTime} and ${s.toTime}.`;
  return null;
}

function setStatus(msg: string, kind: "info" | "error" | "success" = "info") {
  const el = $("reserve-status");
  if (!el) return;
  el.textContent = msg;
  el.dataset.kind = kind;
  el.classList.toggle("hidden", !msg);
}

async function init() {
  const form = $("reserve-form") as HTMLFormElement | null;
  const locationSelect = $("reserve-location") as HTMLSelectElement | null;
  const submitBtn = $("reserve-submit") as HTMLButtonElement | null;
  const successPanel = $("reserve-success");
  const fbLink = $("reserve-fb-link") as HTMLAnchorElement | null;
  const whenHint = $("reserve-when-hint");
  if (!form || !locationSelect || !submitBtn) return;

  // WP-S2c: App Check (and its reCAPTCHA download) starts on the first touch of the
  // form, not at page load — the branch list below is a public read that needs no token.
  const warmAppCheck = () => {
    try { getAppCheckInstance(); } catch { /* misconfigured env — surfaced on submit */ }
  };
  form.addEventListener("focusin", warmAppCheck, { once: true });
  form.addEventListener("pointerdown", warmAppCheck, { once: true, passive: true });

  const locations = new Map<string, Location>();
  const branches = readEmbeddedBranches();
  const v2Notice = $("reserve-v2-notice");
  const reserveFields = Array.from(form.querySelectorAll<HTMLElement>("[data-reserve-field]"));
  let branchCheckSeq = 0;

  function setFormWired(wired: boolean, storeId: string) {
    for (const el of reserveFields) el.classList.toggle("hidden", !wired);
    if (wired) {
      v2Notice?.classList.add("hidden");
      submitBtn!.disabled = false;
    } else {
      const loc = locations.get(storeId);
      const branch = findBranchByV1Id(branches, storeId);
      renderUnwiredNotice(v2Notice, "Call the branch to book", branch, loc?.fbPageLink);
      v2Notice?.classList.remove("hidden");
      submitBtn!.disabled = true;
    }
  }

  async function syncBranchState() {
    const seq = ++branchCheckSeq;
    const storeId = locationSelect!.value;
    const branch = findBranchByV1Id(branches, storeId);
    const wired = await isWired(branch ?? {}, "reserve");
    if (seq !== branchCheckSeq) return;
    setFormWired(wired, storeId);
    if (wired) updateScheduleHint();
  }

  function updateScheduleHint() {
    if (!whenHint) return;
    const loc = locations.get(locationSelect!.value);
    const text = loc ? describeSchedule(loc.schedule) : "";
    whenHint.textContent = text;
    whenHint.classList.toggle("hidden", !text);
  }
  locationSelect.addEventListener("change", () => void syncBranchState());

  setStatus("Loading branches…");
  try {
    const res = await publicFetch("/api/reservation-locations");
    const json = await res.json();
    if (!res.ok || !json?.ok) throw new Error(json?.error || "Could not load branches");
    const list: Location[] = json.locations || [];
    locationSelect.innerHTML = "";
    if (list.length === 0) {
      const opt = document.createElement("option");
      opt.textContent = "No branches are accepting online reservations right now";
      opt.value = "";
      locationSelect.appendChild(opt);
      submitBtn.disabled = true;
    } else {
      for (const loc of list) {
        locations.set(loc.storeId, loc);
        const opt = document.createElement("option");
        opt.value = loc.storeId;
        opt.textContent = loc.displayName;
        locationSelect.appendChild(opt);
      }
      await syncBranchState();
    }
    setStatus("");
  } catch (e: any) {
    setStatus(friendlyError(e, "Online booking isn't loading right now. Please try again in a minute."), "error");
    showFallbackContact("reserve-fallback");
    submitBtn.disabled = true;
    return;
  }

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    submitBtn.disabled = true;
    setStatus("Sending your request…");

    const storeId = locationSelect.value;
    const customerName = ($("reserve-name") as HTMLInputElement).value.trim();
    const phone = ($("reserve-phone") as HTMLInputElement).value.trim();
    const partySize = parseInt(($("reserve-party") as HTMLInputElement).value, 10);
    const whenLocal = ($("reserve-when") as HTMLInputElement).value;
    const notes = ($("reserve-notes") as HTMLTextAreaElement).value.trim();
    const reservedForMs = whenLocal ? new Date(whenLocal).getTime() : NaN;

    if (!storeId) return setStatus("Please choose a branch.", "error"), void (submitBtn.disabled = false);
    const branch = findBranchByV1Id(branches, storeId);
    if (!(await isWired(branch ?? {}, "reserve"))) {
      setFormWired(false, storeId);
      setStatus("");
      return;
    }
    if (customerName.length < 1) return setStatus("Please enter your name.", "error"), void (submitBtn.disabled = false);
    if (!Number.isInteger(partySize) || partySize < 1) return setStatus("Enter a valid party size.", "error"), void (submitBtn.disabled = false);
    if (phone && !isCompletePhone(phone)) return setStatus("Please enter a complete mobile number (e.g. 09xx xxx xxxx), or leave it blank.", "error"), void (submitBtn.disabled = false);
    if (!Number.isFinite(reservedForMs)) return setStatus("Choose a date and time.", "error"), void (submitBtn.disabled = false);

    const schedErr = scheduleError(locations.get(storeId)?.schedule ?? null, reservedForMs);
    if (schedErr) return setStatus(schedErr, "error"), void (submitBtn.disabled = false);

    // Shared event id + Facebook browser cookies, so the browser pixel and the
    // server-side Conversions API event deduplicate into one conversion.
    const getCookie = (n: string): string | null =>
      document.cookie.split("; ").find((c) => c.startsWith(n + "="))?.split("=")[1] ?? null;
    const eventId =
      (self.crypto && "randomUUID" in self.crypto)
        ? self.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const fbp = getCookie("_fbp");
    const fbc = getCookie("_fbc");

    try {
      const res = await appCheckedFetch("/api/reserve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storeId,
          customerName,
          phone: phone || null,
          partySize,
          reservedForMs,
          notes: notes || null,
          eventId,
          eventSourceUrl: location.href,
          fbp,
          fbc,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) throw new Error(json?.error || "Could not submit your reservation");

      // Meta Pixel conversion (browser side). Shares eventID with the server-side
      // Conversions API event so Meta counts a single deduplicated conversion.
      try {
        (window as any).fbq?.("track", "Schedule", {
          content_name: "Reservation",
          content_category: storeId,
          num_items: partySize,
        }, { eventID: eventId });
      } catch { /* pixel not loaded (dev/no-consent) — ignore */ }

      // Success: hide the form, show confirmation + the branch's Messenger link.
      form.classList.add("hidden");
      showFallbackContact("reserve-fallback", false);
      setStatus("");
      if (successPanel) successPanel.classList.remove("hidden");
      const loc = locations.get(storeId);
      if (fbLink) {
        if (loc?.fbPageLink) {
          fbLink.href = loc.fbPageLink;
          fbLink.classList.remove("hidden");
        } else {
          fbLink.classList.add("hidden");
        }
      }
    } catch (e: any) {
      setStatus(friendlyError(e, "We couldn't send your request. Please try again, or call the branch."), "error");
      showFallbackContact("reserve-fallback");
      submitBtn.disabled = false;
    }
  });
}

init();
