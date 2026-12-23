// Hidden admin page: sign in (Firebase Auth, allow-listed by Firestore rules)
// and manage the branch -> POS storeId + Facebook-link map stored in this
// project's `reservationLocations` collection. Writes are rejected by rules for
// non-allow-listed users, so a leaked URL alone grants nothing.

import { getFirebaseApp } from "../lib/firebase-client";
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
} from "firebase/auth";
import {
  getFirestore,
  collection,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  serverTimestamp,
} from "firebase/firestore";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

const app = getFirebaseApp();
const auth = getAuth(app);
const db = getFirestore(app);

const loginPanel = $("admin-login");
const appPanel = $("admin-app");
const loginForm = $("admin-login-form") as HTMLFormElement | null;
const loginError = $("admin-login-error");
const whoami = $("admin-whoami");
const listEl = $("admin-list");
const addForm = $("admin-add-form") as HTMLFormElement | null;

function setLoginError(msg: string) {
  if (!loginError) return;
  loginError.textContent = msg;
  loginError.classList.toggle("hidden", !msg);
}

async function loadList() {
  if (!listEl) return;
  listEl.innerHTML = "<p class='text-ink-soft text-sm'>Loading…</p>";
  try {
    const snap = await getDocs(collection(db, "reservationLocations"));
    if (snap.empty) {
      listEl.innerHTML = "<p class='card px-4 py-3 text-ink-soft text-sm'>No locations configured yet.</p>";
      return;
    }
    listEl.innerHTML = "";
    snap.forEach((d) => {
      const r = d.data() as any;
      const row = document.createElement("div");
      row.className = "card p-3 flex flex-wrap items-center gap-2 justify-between";
      row.innerHTML = `
        <div class="min-w-0">
          <div class="font-semibold text-ink">${escapeHtml(r.displayName || "(no name)")}
            ${r.enabled === false ? "<span class='pill pill-sand ml-1'>Disabled</span>" : ""}
          </div>
          <div class="text-xs text-ink-soft break-all">store: ${escapeHtml(r.storeId || "—")}</div>
          <div class="text-xs text-ink-soft break-all">fb: ${escapeHtml(r.fbPageLink || "—")}</div>
        </div>`;
      const actions = document.createElement("div");
      actions.className = "flex items-center gap-2";

      const toggleBtn = document.createElement("button");
      toggleBtn.className = "btn btn-outline btn-sm min-h-11";
      toggleBtn.textContent = r.enabled === false ? "Enable" : "Disable";
      toggleBtn.onclick = async () => {
        await updateDoc(doc(db, "reservationLocations", d.id), { enabled: r.enabled === false, updatedAt: serverTimestamp() });
        loadList();
      };

      const delBtn = document.createElement("button");
      delBtn.className = "btn btn-outline btn-sm min-h-11 !border-brand/30 !text-brand-deep";
      delBtn.textContent = "Delete";
      delBtn.onclick = async () => {
        if (!confirm(`Delete mapping for "${r.displayName}"?`)) return;
        await deleteDoc(doc(db, "reservationLocations", d.id));
        loadList();
      };

      actions.append(toggleBtn, delBtn);
      row.appendChild(actions);
      listEl.appendChild(row);
    });
  } catch (e: any) {
    listEl.innerHTML = `<p class='rounded-lg border border-brand/25 bg-brand-wash px-3 py-2 text-brand-deep text-sm font-medium'>${escapeHtml(e?.message || "Failed to load")}</p>`;
  }
}

function escapeHtml(s: string) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

loginForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  setLoginError("");
  const email = ($("admin-email") as HTMLInputElement).value.trim();
  const password = ($("admin-password") as HTMLInputElement).value;
  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (err: any) {
    setLoginError("Sign-in failed. Check your credentials.");
  }
});

$("admin-signout")?.addEventListener("click", () => signOut(auth));

addForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const displayName = ($("add-name") as HTMLInputElement).value.trim();
  const storeId = ($("add-store") as HTMLInputElement).value.trim();
  const fbPageLink = ($("add-fb") as HTMLInputElement).value.trim();
  if (!displayName || !storeId) return;
  try {
    await addDoc(collection(db, "reservationLocations"), {
      displayName,
      storeId,
      fbPageLink: fbPageLink || null,
      enabled: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    addForm.reset();
    loadList();
  } catch (err: any) {
    alert(err?.message || "Could not save. Are you allow-listed?");
  }
});

onAuthStateChanged(auth, (user) => {
  const signedIn = !!user;
  loginPanel?.classList.toggle("hidden", signedIn);
  appPanel?.classList.toggle("hidden", !signedIn);
  if (whoami && user) whoami.textContent = user.email || "";
  if (signedIn) loadList();
});
