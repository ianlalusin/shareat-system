# forms

## Overview

Checked forms, per-field feedback and editable-record state transitions.

Parent blueprint: [up one directory](../README.md).

## Interface

- [index.ts](./index.ts) — `CheckedForm`, `CheckedFormProps`, `FieldCheck`, `FieldCheckView`, `CheckContext`, `CheckSummary`, `CHECKED_FORM_INITIAL`, `checkedFormReducer`, `checkContextValue`, `onCheckedSubmit`, `watchFormReset`, `fieldCheckLine`, `planFieldAria`, `planFieldRelease`, `CheckedFormState`, `CheckedFormEvent`, `CheckCtx`, `FieldCheckLine`, `AriaCurrent`, `AriaPlan`, `EditableRecord`, `EditableRecordView`, `editableRecordReducer`, `createEditRegistry`, `runEditableAction`, `selectIsDirty`, `planApply`, `changedNames`, `editableRecordInitialState`, `TYPED_DROPPED_MESSAGE`, `notAppliedMessage`, `EDITABLE_RECORD_INITIAL`, `OTHER_DIRTY_MESSAGE`, `EditableRecordProps`, `EditableRecordViewProps`, `EditableRecordState`, `EditableRecordEvent`, `EditRegistryEntry`, `EditRequestResult`, `ChangeControl`, `ApplyControl`, `ApplyAssignment`.
- [CheckSummary.tsx](./CheckSummary.tsx) — `CheckSummary`.
- [CheckedForm.tsx](./CheckedForm.tsx) — `CheckedFormProps`, `CheckedForm`.
- [EditableRecord.tsx](./EditableRecord.tsx) — `OTHER_DIRTY_MESSAGE`, `TYPED_DROPPED_MESSAGE`, `EditableRecordState`, `EditableRecordEvent`, `EDITABLE_RECORD_INITIAL`, `editableRecordInitialState`, `notAppliedMessage`, `editableRecordReducer`, `EditRegistryEntry`, `EditRequestResult`, `createEditRegistry`, `selectIsDirty`, `runEditableAction`, `ChangeControl`, `changedNames`, `ApplyControl`, `ApplyAssignment`, `planApply`.
- [FieldCheck.tsx](./FieldCheck.tsx) — `FieldCheckView`, `FieldCheck`.
- [check-dom.ts](./check-dom.ts) — `readRuledValues`, `ruledTarget`, `focusControl`, `syncForeignSubmits`.
- [check-state.ts](./check-state.ts) — `CheckedFormState`, `CHECKED_FORM_INITIAL`, `CheckedFormEvent`, `checkedFormReducer`, `CheckCtx`, `checkContextValue`, `onCheckedSubmit`, `watchFormReset`, `FieldCheckLine`, `fieldCheckLine`, `AriaCurrent`, `AriaPlan`, `planFieldAria`, `ReleasePlan`, `planFieldRelease`.
- [context.ts](./context.ts) — `CheckContext`.

## Invariants

- Files declaring `use client` execute browser state/effects; props and callbacks form their component boundary.
- Live field checks and editable state aid the user; server validation remains authoritative. Preserve persistent live-region feedback and lock/unlock transitions.

## Side Effects

- Browser effects synchronize component state with DOM, timers or external subscriptions; cleanup is owned by the relevant effect.

## Verification

Commands available from the repository root: `npm run typecheck`; `npm run test` (ERP/shared unit project); `npm run test:integration` (database suite, real PostgreSQL). Select affected tests when changing implementation, and coordinate shared test-database access. These commands were not run for this documentation-only change.

Coverage: 8 local production/configuration files scanned; 35,439 bytes, at most 300 lines per implementation file. This contract lists the inspected boundary; large files may contain additional declarations beyond that window.

## One record, one Edit button, one save (T-689)

A record with several editable blocks gets ONE `EditableRecord` (one Edit button, one dialog, one Save), not one per block. The recipe, used first by `/items/[id]`:

1. **Page**: compute what this person may change once (`const may = { flags, name, ... }` from the same `can()` calls the page already makes; a presentation aid, the domain is the gate). Draw a group of fields only when allowed; with nothing allowed, no Edit button. Pass `typed`, `errorField={sp.field}` and `errorText={sp.error}`.
2. **Rules**: `rules` takes one set. For a form holding several, build it with `mergeFieldRules('area.form', ...(may.x ? [X_RULES] : []))`, only the sets of the groups drawn (an absent field reads as blank and would block Save).
3. **Lists that belong to the record** (other names, tags): `ChipListField`. Removing is staged; the form carries `<name>Sent`, `<name>Keep`, `<name>Add`, `<name>Draft`; Cancel restores the stored list.
4. **Action**: `requireActor` -> parse (a field absent from the post is not looked at) -> one `withOrgPrincipal` -> a thin domain `saveX(tx, actor, input)` that diffs each submitted field against the stored value and calls the EXISTING rule owner only for a changed field, in a stated order (write the order and why in its header). No rule of its own.
5. **Refusal**: wrap each call in `refuseAtField(field, err)` (`@shareat/domain`); the action unwraps with `fieldOfRefusal`, and returns `redirectWithFlash(path, {}, { error, field: <control id>, typed: keepTyping(...) })`. Nothing saved, the sentence shows in the dialog and the page banner, the named control is marked (`aria-invalid`) and focused, typed values stay. The control id must match `^[a-z0-9-]{1,40}$` and be the element's `id`.
6. **Stays separate**: per-row controls, destructive actions (with their confirm), and anything needing a different capability than the rest.

Files added by T-689: [error-mark.ts](./error-mark.ts) (`markErrorField`, `clearErrorMarks`, `ERROR_MARK_ATTR`), [chip-list.ts](./chip-list.ts) (`chipListReducer`, `initialChipList`, `chipText`), [ChipListField.tsx](./ChipListField.tsx) (`ChipListField`).
