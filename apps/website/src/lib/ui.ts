/** 1998 -> "1,998" (no decimals, PH locale) */
export const peso = (amount: number): string =>
  new Intl.NumberFormat("en-PH", { maximumFractionDigits: 0 }).format(amount);

export const pesoSign = (amount: number): string => `₱${peso(amount)}`;

// Ignore trailing slashes on both sides: /menu and /menu/ are the same page,
// and the links carry the slash so they match the canonical URL.
const withoutTrailingSlash = (path: string): string =>
  path.length > 1 ? path.replace(/\/+$/, "") : "/";

export const samePath = (pathname: string, href: string): boolean => {
  const current = withoutTrailingSlash(pathname);
  const target = withoutTrailingSlash(href);
  return target === "/" ? current === "/" : current === target || current.startsWith(`${target}/`);
};
