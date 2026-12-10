# Human models (T-659 S2)

Copied byte-for-byte from `node_modules/@vladmandic/human/models/` at the pinned version (`apps/erp/package.json`: 3.3.6, MIT).
Served from our own origin so the clock terminal never calls a CDN at run time. Used by `apps/erp/src/lib/terminal/face/engine.ts`:

| File | Job |
|---|---|
| `blazeface.*` | find the face |
| `facemesh.*` | 468 landmarks: eyes, mouth, head turn for the challenge |
| `faceres.*` | the 1024-number embedding of the selfie (the server compares it) |

Do not edit. To change the library version, change the pin and re-copy these three pairs from the new package.
