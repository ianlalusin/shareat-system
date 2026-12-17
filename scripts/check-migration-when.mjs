// CI guard: a PR's new migration must have a journal `when` NEWER than everything on the base branch.
// Why: drizzle's migrator applies only migrations whose `when` is greater than the newest one already
// applied. A new migration with an older `when` than one merged to main after the PR branched is
// SILENTLY SKIPPED in production. Node built-ins only (runs before `npm ci`).
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const JOURNAL = 'packages/db/migrations/meta/_journal.json';

/**
 * Pure comparison. Each argument is a list of `{ tag, when }` journal entries.
 * "New" = present at head but with a tag absent from the base tip (a rename that keeps the tag is not new).
 * Returns { ok, baseMax, baseNewestTag, failures: [{ tag, when }] }.
 */
export function checkMigrationWhen({ head, base, mergeBase = [] }) {
  const known = new Set([...base, ...mergeBase].map((e) => e.tag));
  const baseAll = [...base, ...mergeBase];
  let newest = null;
  for (const e of baseAll) if (newest === null || e.when > newest.when) newest = e;
  const baseMax = newest ? newest.when : -Infinity;
  const failures = head.filter((e) => !known.has(e.tag) && !(e.when > baseMax)).map((e) => ({ tag: e.tag, when: e.when }));
  return { ok: failures.length === 0, baseMax, baseNewestTag: newest ? newest.tag : null, failures };
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
const entriesAt = (rev) => JSON.parse(git(['show', `${rev}:${JOURNAL}`])).entries;

function main() {
  const baseBranch = process.env.GITHUB_BASE_REF || 'main';
  const remote = `origin/${baseBranch}`;
  try {
    git(['rev-parse', '--verify', '--quiet', remote]);
  } catch {
    git(['fetch', 'origin', baseBranch]);
  }
  let mergeBaseSha = null;
  try {
    mergeBaseSha = git(['merge-base', 'HEAD', remote]).trim();
  } catch {
    console.warn(`check-migration-when: no merge base with ${remote} (shallow clone?) - comparing against its tip only`);
  }
  const head = entriesAt('HEAD');
  const base = entriesAt(remote);
  const mergeBase = mergeBaseSha ? entriesAt(mergeBaseSha) : [];
  const r = checkMigrationWhen({ head, base, mergeBase });
  if (r.ok) {
    console.log(`check-migration-when: ok (base newest ${r.baseNewestTag} when=${r.baseMax})`);
    return 0;
  }
  for (const f of r.failures) {
    console.error(
      `check-migration-when: migration "${f.tag}" has when=${f.when}, but ${remote} already has when up to ${r.baseMax}. ` +
        `Production would silently skip it. Renumber after ${r.baseNewestTag}: give it a later number and a "when" greater than ${r.baseMax}.`,
    );
  }
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main());
