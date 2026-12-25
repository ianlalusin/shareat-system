# T-789: the demo banner never shows on the live customer app (DEF-1092)

Status: done (25 Dec 2026)
Problem: since T-721 a production build uses the real server, yet every page except /lobby said "Demo - sample data, nothing is sent to the store".
Rule: the banner shows only when `customerSource() === 'fixture'` and the path is not under /lobby. No new setting, no other change of look.
Proof: `apps/customer/src/lib/__tests__/demo-banner.test.ts` (never on a production build on any path; kept on the fixture pages).
