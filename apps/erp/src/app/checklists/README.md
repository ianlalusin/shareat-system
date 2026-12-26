# checklists

## Overview

The day's shift checklists at `/checklists` (T-779): the list, and the pieces the record page uses.

## Interface

- [page.tsx](./page.tsx): the day's list for the top-bar store, Missing first; `?date=` picks another day.
- [[templateId]](./%5BtemplateId%5D/README.md): one list on one day.
- [actions.ts](./actions.ts): send, send again, send back, accept. Thin adapters.
- [FillForm.tsx](./FillForm.tsx), [ReviewForm.tsx](./ReviewForm.tsx): the client forms.
- [ReadItems.tsx](./ReadItems.tsx): the read-only rows. [StateTile.tsx](./StateTile.tsx): the state box.
- [use-draft.ts](./use-draft.ts): ticks and notes kept on the device until the server accepts them. [use-send.ts](./use-send.ts): the server's words, or "check the internet" when offline.
- [view.ts](./view.ts), [lib.ts](./lib.ts): ordering and words; reads.

## Invariants

- Every list draws the photo tile (64 px) first and the words beside it. A row with no photo to show draws [StateTile.tsx](./StateTile.tsx), a box with the row's state.
- What is due, whether the day still takes a send, missing photos, positions and "not your own" are decided by the domain, never here.
- A new send keeps one report id across retries, so a lost answer never makes a second report.

Parent blueprint: [up one directory](../README.md).
