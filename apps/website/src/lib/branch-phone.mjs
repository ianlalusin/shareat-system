// A real phone number has at least this many digits — filters out POS data-entry
// junk (a stray "0" typed as a default) without assuming one specific country format.
const MIN_PHONE_DIGITS = 7;

function isPlausiblePhone(value) {
  const digitCount = (value.match(/\d/g) || []).length;
  return digitCount >= MIN_PHONE_DIGITS;
}

// Resolves the phone number to show for a branch: the live POS contact
// number wins when set and plausible, otherwise the branch's own hand-typed
// fallback. Absence in both sources is a valid state (no number to show),
// not an error.
export function resolvePhone(livePhone, fallbackPhone) {
  const live = typeof livePhone === "string" ? livePhone.trim() : "";
  if (live && isPlausiblePhone(live)) return live;
  const fallback = typeof fallbackPhone === "string" ? fallbackPhone.trim() : "";
  return fallback || null;
}
