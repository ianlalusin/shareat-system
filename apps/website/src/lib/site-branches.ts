// Maps branch ids to build-time branch content and tells v1 ids from v2 UUIDs (T-778 WO-9b).
// Pages serialize `branchesForScript(entries)` into `<script type="application/json" id="site-branches">`.

export type SiteBranchInfo = {
  slug?: string | null;
  storeId: string | null; // v1 id
  storeCode: string | null; // v2 code
  name: string;
  address: string;
  phone: string | null;
  facebook?: string | null;
  geo: { lat: number; lng: number } | null;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isV2StoreId(id: string | null | undefined): boolean {
  return typeof id === "string" && UUID_RE.test(id.trim());
}

export function normalizeCode(code: string | null | undefined): string {
  return typeof code === "string" ? code.trim().toLowerCase() : "";
}

export function siteApiBase(): string {
  const env = typeof import.meta !== "undefined" ? (import.meta.env as unknown as Record<string, string | undefined> | undefined) : undefined;
  const raw = env?.PUBLIC_SITE_API_BASE;
  return String(raw ?? "").trim().replace(/\/+$/, "");
}

export function hasCodedBranch(branches: readonly SiteBranchInfo[]): boolean {
  return branches.some((b) => normalizeCode(b.storeCode) !== "");
}

export function findBranchByCode(branches: readonly SiteBranchInfo[], code: string | null | undefined): SiteBranchInfo | null {
  const norm = normalizeCode(code);
  if (!norm) return null;
  return branches.find((b) => normalizeCode(b.storeCode) === norm) ?? null;
}

export function findBranchByV1Id(branches: readonly SiteBranchInfo[], storeId: string | null | undefined): SiteBranchInfo | null {
  if (!storeId) return null;
  return branches.find((b) => b.storeId === storeId) ?? null;
}

export function findBranchBySlug(branches: readonly SiteBranchInfo[], slug: string | null | undefined): SiteBranchInfo | null {
  if (!slug) return null;
  return branches.find((b) => b.slug === slug) ?? null;
}

export function findBranchForStore(
  branches: readonly SiteBranchInfo[],
  storeId: string | null | undefined,
  storeCode?: string | null,
): SiteBranchInfo | null {
  if (storeCode) {
    const byCode = findBranchByCode(branches, storeCode);
    if (byCode) return byCode;
  }
  if (!storeId || isV2StoreId(storeId)) return null;
  return findBranchByV1Id(branches, storeId);
}

/** Build-time helper for Astro pages using `getCollection("branches")`. */
export function branchesForScript(
  entries: readonly {
    id?: string;
    slug?: string;
    data: {
      slug?: string;
      storeId?: string | null;
      storeCode?: string | null;
      name: string;
      address: string;
      phone?: string | null;
      geo?: { lat: number; lng: number } | null;
      social?: { facebook?: string | null; facebookPage?: string | null } | null;
    };
  }[],
): SiteBranchInfo[] {
  return entries.map((e) => ({
    slug: e.slug || e.data.slug || (typeof e.id === "string" ? e.id.replace(/\.md$/, "") : null),
    storeId: e.data.storeId?.trim() || null,
    storeCode: e.data.storeCode?.trim() || null,
    name: e.data.name,
    address: e.data.address,
    phone: e.data.phone?.trim() || null,
    facebook: e.data.social?.facebook?.trim() || e.data.social?.facebookPage?.trim() || null,
    geo: e.data.geo ? { lat: e.data.geo.lat, lng: e.data.geo.lng } : null,
  }));
}

/** Escape `<` so embedded JSON can never close a `<script>` tag. */
export function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

export function readEmbeddedBranches(doc: Document | null = typeof document === "undefined" ? null : document): SiteBranchInfo[] {
  const el =
    doc?.getElementById("site-branches") ||
    doc?.getElementById("sr-site-branches") ||
    doc?.getElementById("chat-site-branches");
  if (!el?.textContent) return [];
  try {
    const parsed = JSON.parse(el.textContent);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((b): b is SiteBranchInfo => !!b && typeof b.name === "string");
  } catch {
    return [];
  }
}

export function telHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const cleaned = phone.replace(/[^\d+]/g, "");
  return cleaned.length >= 7 ? `tel:${cleaned}` : null;
}

export type UnwiredContact = { kind: "phone" | "facebook"; label: string; href: string };

/** Phone tap-to-call link if set, else the branch's Facebook link (WO-9c). */
export function unwiredContactFor(
  branch: Pick<SiteBranchInfo, "phone" | "facebook"> | null | undefined,
  fallbackFb?: string | null,
): UnwiredContact | null {
  const phone = branch?.phone?.trim() || null;
  const tel = telHref(phone);
  if (phone && tel) return { kind: "phone", label: phone, href: tel };
  const fb = branch?.facebook?.trim() || fallbackFb?.trim() || null;
  if (fb && /^https?:\/\//i.test(fb)) return { kind: "facebook", label: "Message on Facebook", href: fb };
  return null;
}

export function renderUnwiredNotice(
  container: HTMLElement | null,
  heading: string,
  branch: Pick<SiteBranchInfo, "phone" | "facebook"> | null | undefined,
  fallbackFb?: string | null,
): void {
  if (!container) return;
  container.textContent = "";
  const title = document.createElement("p");
  title.className = "font-semibold text-ink";
  title.textContent = heading;
  container.appendChild(title);
  const contact = unwiredContactFor(branch, fallbackFb);
  if (contact) {
    const a = document.createElement("a");
    a.href = contact.href;
    a.className = "btn btn-brand mt-3 min-h-11 inline-flex items-center justify-center";
    if (contact.kind === "facebook") {
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    }
    a.textContent = contact.label;
    container.appendChild(a);
  }
}
