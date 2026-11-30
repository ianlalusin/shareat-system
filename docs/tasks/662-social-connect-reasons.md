# T-662 - the page-connect check says why it failed

**Problem (Ian, 30 Nov, live):** connecting a Facebook page on /settings/social always said "Facebook says this token is not for that page", even with a valid page token for that exact page id. `fetchPageIdForToken` returned null for every failure (network, timeout, non-2xx, bad body) and `assertTokenOwnsPage` mapped null and a real mismatch to one sentence. Nobody could see the real reason on the production server.

## Change
1. `packages/domain/src/social/meta.ts`: `fetchPageIdForToken` returns `PageIdResult`: `{ok:true,pageId}` or `{ok:false,kind}` with kind `unreachable` (reason = safe network cause code, `timeout`, or `network error`), `refused` (HTTP status plus Meta's numeric `error.code` / `error_subcode` only) or `bad_reply`. One `logger.warn` per failure (kind, status, codes, reason). Meta's message text and the token are never kept, shown or logged (T-654 rule kept).
2. `packages/ai/src/errors.ts` + `http.ts`: `AiProviderError.causeCode`, set from `e.cause.code` only when it matches `^[A-Z0-9_]{2,40}$`. Message unchanged.
3. `packages/domain/src/social/channels.ts`: `assertTokenOwnsPage` (connect and edit, still called with no transaction open) says unreachable / refused (code) / unreadable / "belongs to another Facebook page (id X). Paste the token made for page Y."
4. `packages/domain/src/field-rules/social.ts`: verify-token sentence now says "Use only letters, numbers, dot (.), dash (-) or underscore (_), 8 to 100 characters. No spaces and no symbols like @ ! #." The field-rule system has no hook to name the first bad character without echoing the value, so it does not.

## Tests
`packages/domain/tests/unit/t654-s1-meta.test.ts`: match, bad body (x3), refused 400 code 190 + subcode, non-numeric code dropped, unreachable with cause code / timeout / free-text dropped, `fetchHttpClient` cause code, verify-token sentence. `packages/domain/tests/integration/t654-s1-social-inbox.test.ts`: mismatch, refused 190, unreachable (connect and edit).
