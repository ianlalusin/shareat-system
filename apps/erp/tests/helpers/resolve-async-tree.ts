import { cloneElement, isValidElement, Suspense, type ReactNode } from 'react';

/**
 * T-704 S4. `renderToStaticMarkup` cannot render an async server component (it prints the Suspense fallback), and a page that streams
 * its old-system reads is made of them. This walks a page's element tree the way Next's server renderer would once every read has
 * arrived: each async function component is called and awaited, each `<Suspense>` is replaced by its resolved children, and everything
 * else (host tags, client components, mocks) is left as it is with its children resolved. Test-only; render the result as usual.
 */
export async function resolveAsyncTree(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map((n) => resolveAsyncTree(n as ReactNode)));
  if (!isValidElement(node)) return node;
  const el = node as { type: unknown; props: { children?: ReactNode } };
  if (typeof el.type === 'function' && el.type.constructor.name === 'AsyncFunction') {
    const out = await (el.type as (p: unknown) => Promise<ReactNode>)(el.props);
    return resolveAsyncTree(out);
  }
  if (typeof el.type === 'function' && !(el.type as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent) {
    // A sync function component may return a tree holding an async part or a Suspense (StoreCard, TendersSection). Expand it;
    // a client component that uses hooks throws outside a render, and is then left as it is with its children resolved.
    let out: ReactNode;
    let ok = true;
    try { out = (el.type as (p: unknown) => ReactNode)(el.props); } catch { ok = false; out = null; }
    if (ok) return resolveAsyncTree(out);
  }
  if (el.type === Suspense) return resolveAsyncTree(el.props.children ?? null);
  if (el.props.children === undefined) return node;
  const kids = await resolveAsyncTree(el.props.children);
  return cloneElement(node, undefined, ...(Array.isArray(kids) ? kids : [kids]));
}
