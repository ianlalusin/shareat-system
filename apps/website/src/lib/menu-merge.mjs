const PREFIX_RE = /^(LT|DT)[-_]\s*/i;

function baseNameOf(packageName) {
  return packageName.replace(PREFIX_RE, "").trim();
}

function priceModel(pkg) {
  if (pkg.isBundle) {
    return {
      type: "bundle",
      bundlePrice: pkg.bundlePrice,
      bundleMaxCap: pkg.bundleMaxCap,
      bundleExtraHeadPrice: pkg.bundleExtraHeadPrice ?? null,
    };
  }
  return { type: "perHead", amount: pkg.pricePerHead };
}

function toMinutes(hhmm) {
  if (typeof hhmm !== "string") return Infinity;
  const match = /^(?:([01]\d|2[0-3])):([0-5]\d)$/.exec(hhmm);
  if (!match) return Infinity;
  const [, h, m] = match;
  return Number(h) * 60 + Number(m);
}

const ALL_DAY_KEY = "__all_day__";

/**
 * @param {Array<object>} storePackages
 * @param {Array<object>} menuSchedules
 * @param {Array<object>} packageCopy
 * @returns {{ sections: Array<{title:string,packages:Array<object>}>, warnings: string[] }}
 */
export function mergeBranchMenu(storePackages, menuSchedules, packageCopy) {
  const scheduleById = new Map(menuSchedules.map((s) => [s.id, s]));
  const copyByBaseName = new Map(packageCopy.map((c) => [c.baseName, c]));
  const warnings = [];

  const enabled = storePackages
    .filter((p) => p.isEnabled !== false)
    .slice()
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  const sectionsByKey = new Map();

  for (const pkgDoc of enabled) {
    const schedule = pkgDoc.menuScheduleId ? scheduleById.get(pkgDoc.menuScheduleId) : null;
    const usable = !!schedule && schedule.isActive !== false && schedule.isArchived !== true;
    const key = usable ? schedule.id : ALL_DAY_KEY;
    const title = usable ? schedule.name : "All Day";
    const startMinutes = usable ? toMinutes(schedule.startTime) : Infinity;

    if (!sectionsByKey.has(key)) {
      sectionsByKey.set(key, { title, startMinutes, packages: [] });
    }

    const baseName = baseNameOf(pkgDoc.packageName);
    const copy = copyByBaseName.get(baseName);
    if (!copy) {
      warnings.push(`No packageCopy entry for "${baseName}" (from "${pkgDoc.packageName}")`);
    }

    sectionsByKey.get(key).packages.push({
      name: pkgDoc.packageName,
      baseName,
      description: copy?.description ?? null,
      meats: copy?.meats ?? [],
      price: priceModel(pkgDoc),
    });
  }

  const sections = [...sectionsByKey.values()]
    .sort((a, b) => {
      if (a.startMinutes !== b.startMinutes) return a.startMinutes < b.startMinutes ? -1 : 1;
      if (a.title === "All Day") return 1;
      if (b.title === "All Day") return -1;
      return a.title.localeCompare(b.title);
    })
    .map(({ title, packages }) => ({ title, packages }));

  return { sections, warnings };
}

/**
 * Compact price facts for a merged branch menu — used by the /menu index cards and the
 * homepage teaser so prices show without a click (WP-D2/D3).
 * @param {{ sections: Array<{title:string,packages:Array<object>}> }} merged
 * @returns {{ fromPerHead: number|null, fromBundle: number|null, lines: Array<{section:string,name:string,label:string}> }}
 */
export function summarizeBranchMenu(merged) {
  let fromPerHead = null;
  let fromBundle = null;
  const lines = [];
  for (const section of merged.sections) {
    for (const pkg of section.packages) {
      if (pkg.price.type === "perHead") {
        if (fromPerHead === null || pkg.price.amount < fromPerHead) fromPerHead = pkg.price.amount;
        lines.push({ section: section.title, name: pkg.baseName, label: `₱${formatPeso(pkg.price.amount)}/head` });
      } else {
        if (fromBundle === null || pkg.price.bundlePrice < fromBundle) fromBundle = pkg.price.bundlePrice;
        const cap = pkg.price.bundleMaxCap ? ` · up to ${pkg.price.bundleMaxCap} pax` : "";
        lines.push({ section: section.title, name: pkg.baseName, label: `₱${formatPeso(pkg.price.bundlePrice)}${cap}` });
      }
    }
  }
  return { fromPerHead, fromBundle, lines };
}

export function formatPeso(amount) {
  return new Intl.NumberFormat("en-PH", { maximumFractionDigits: 0 }).format(amount);
}
