// T-384: client form components. Kept apart from `@/components/ui`, which stays server-safe.
// T-440: live field checks (CheckedForm, FieldCheck, the check context and its pure logic).
export { CheckedForm } from './CheckedForm';
// T-653: Select all / Clear for a set of ticks.
export { CheckAllButtons } from './CheckAllButtons';
export type { CheckAllButtonsProps } from './CheckAllButtons';
export type { CheckedFormProps } from './CheckedForm';
export { FieldCheck, FieldCheckView } from './FieldCheck';
export { CheckContext } from './context';
export { CheckSummary } from './CheckSummary';
// T-475: business-rule lines (blockers and warnings) and the lookup that feeds one.
export { RuleCheck, RuleFactsContext } from './RuleCheck';
export { useLookupCheck } from './useLookupCheck';
export { useFormValues } from './useFormValues';
export {
  CHECKED_FORM_INITIAL,
  checkedFormReducer,
  checkContextValue,
  onCheckedSubmit,
  watchFormReset,
  fieldCheckLine,
  planFieldAria,
  planFieldRelease,
} from './check-state';
export type { CheckedFormState, CheckedFormEvent, CheckCtx, FieldCheckLine, AriaCurrent, AriaPlan } from './check-state';
export {
  EditableRecord,
  EditableRecordView,
  RecordSummary,
  editableRecordReducer,
  createEditRegistry,
  runEditableAction,
  selectIsDirty,
  planApply,
  applyTyped,
  formChangedNames,
  changedNames,
  editableRecordInitialState,
  TYPED_DROPPED_MESSAGE,
  notAppliedMessage,
  EDITABLE_RECORD_INITIAL,
  OTHER_DIRTY_MESSAGE,
} from './EditableRecord';
export type {
  EditableRecordProps,
  SummaryRow,
  EditableRecordViewProps,
  EditableRecordState,
  EditableRecordEvent,
  EditRegistryEntry,
  EditRequestResult,
  ChangeControl,
  ApplyControl,
  ApplyAssignment,
} from './EditableRecord';
// T-689: a record's own list edited as chips inside its one form, and the mark a refused save puts on the control it names.
export { ChipListField } from './ChipListField';
export type { ChipListFieldProps } from './ChipListField';
export { chipListReducer, initialChipList, chipText } from './chip-list';
export type { Chip, ChipListState, ChipListEvent } from './chip-list';
export { markErrorField, clearErrorMarks, ERROR_MARK_ATTR } from './error-mark';
