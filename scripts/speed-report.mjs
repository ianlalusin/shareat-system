#!/usr/bin/env node
/**
 * T-703 R4 - rank what is slow, from the `speed` log lines the ERP writes (packages/core/src/speed.ts).
 *
 *   journalctl -u shareat-erp --since "7 days ago" -o cat | node scripts/speed-report.mjs
 *   node scripts/speed-report.mjs < saved.log           (journald's default prefix is fine too)
 *   node scripts/speed-report.mjs --top 20 --json < saved.log
 *
 * Reads stdin only; writes nothing; touches no database. Lines that are not speed lines are ignored and counted.
 * p50/p95 are nearest-rank over the requests that have a time (an `error` line from onRequestError has none).
 */
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

export function parseLine(line) {
  const i = line.indexOf('{');
  if (i < 0) return null;
  let o;
  try {
    o = JSON.parse(line.slice(i));
  } catch {
    return null;
  }
  if (!o || o.speed !== 1 || (o.kind !== 'page' && o.kind !== 'action') || typeof o.name !== 'string') return null;
  return o;
}

export function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

export function aggregate(records) {
  const groups = new Map();
  for (const r of records) {
    const key = `${r.kind}\u0000${r.name}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { kind: r.kind, name: r.name, times: [], count: 0, refused: 0, errors: 0, stmts: [] }));
    g.count += 1;
    if (r.outcome === 'refused') g.refused += 1;
    if (r.outcome === 'error') g.errors += 1;
    if (typeof r.ms === 'number') g.times.push(r.ms);
    if (typeof r.stmts === 'number' && typeof r.ms === 'number') g.stmts.push(r.stmts);
  }
  return [...groups.values()].map((g) => {
    const t = [...g.times].sort((a, b) => a - b);
    const total = t.reduce((a, b) => a + b, 0);
    return {
      kind: g.kind, name: g.name, count: g.count, refused: g.refused, errors: g.errors,
      p50: percentile(t, 50), p95: percentile(t, 95), max: t.length ? t[t.length - 1] : null,
      totalMs: Math.round(total),
      stmtsAvg: g.stmts.length ? Math.round((g.stmts.reduce((a, b) => a + b, 0) / g.stmts.length) * 10) / 10 : null,
      stmtsMax: g.stmts.length ? Math.max(...g.stmts) : null,
    };
  });
}

const by = (field) => (a, b) => (b[field] ?? -1) - (a[field] ?? -1);

export function rank(rows, kind, field, top) {
  return rows.filter((r) => r.kind === kind && r[field] !== null).sort(by(field)).slice(0, top);
}

function table(title, rows) {
  const out = [`\n== ${title} ==`];
  if (rows.length === 0) return out.concat('(none)').join('\n');
  out.push(['count', 'p50', 'p95', 'max', 'total_ms', 'stmts_avg', 'stmts_max', 'refused', 'errors', 'name'].join('\t'));
  for (const r of rows) out.push([r.count, r.p50, r.p95, r.max, r.totalMs, r.stmtsAvg, r.stmtsMax, r.refused, r.errors, r.name].join('\t'));
  return out.join('\n');
}

export function report(records, top = 20) {
  const rows = aggregate(records);
  return {
    requests: records.length,
    pagesByP95: rank(rows, 'page', 'p95', top),
    pagesByTotal: rank(rows, 'page', 'totalMs', top),
    actionsByP95: rank(rows, 'action', 'p95', top),
    actionsByTotal: rank(rows, 'action', 'totalMs', top),
    pagesByStatements: rank(rows, 'page', 'stmtsAvg', top),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const ti = args.indexOf('--top');
  const top = ti >= 0 ? Number(args[ti + 1]) || 20 : 20;
  const records = [];
  let other = 0;
  for await (const line of createInterface({ input: process.stdin })) {
    const r = parseLine(line);
    if (r) records.push(r);
    else other += 1;
  }
  const rep = report(records, top);
  if (args.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ ...rep, ignoredLines: other })}\n`);
    return;
  }
  process.stdout.write(
    [
      `speed lines: ${rep.requests}   other lines ignored: ${other}`,
      table(`Top ${top} pages by p95 (ms)`, rep.pagesByP95),
      table(`Top ${top} pages by total time`, rep.pagesByTotal),
      table(`Top ${top} actions by p95 (ms)`, rep.actionsByP95),
      table(`Top ${top} actions by total time`, rep.actionsByTotal),
      table(`Top ${top} pages by statements per request (average)`, rep.pagesByStatements),
    ].join('\n') + '\n',
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
