// T-334 slice 3: the one import path for the shared UI primitives (`@/components/ui`).
// Created by the orchestrator before tranche 1 so parallel adopters never race to create it.
export { Button } from './Button';
export type { ButtonProps, ButtonVariant } from './Button';
export { Input } from './Input';
export type { InputProps } from './Input';
export { Card } from './Card';
export type { CardProps } from './Card';
export { FormGrid, Field, FieldGroup, FormSection, CardGrid } from './FormGrid';
export type { FormGridProps, FieldProps, FieldSize } from './FormGrid';
// T-387 S3: the missing kit.
export { Badge } from './Badge';
export type { BadgeProps } from './Badge';
export { Banner } from './Banner';
export type { BannerProps, BannerTone } from './Banner';
export { FlashBanner } from './FlashBanner';
export { Select } from './Select';
export type { SelectProps } from './Select';
export { Textarea } from './Textarea';
export type { TextareaProps } from './Textarea';
export { Checkbox } from './Checkbox';
export type { CheckboxProps } from './Checkbox';
export { Table, Th, Td, NumTd, LinkRow, RowButton, RowLink, RowAction, ROW_LINK_STRETCH } from './Table';
export type { TableCardSummary } from './Table';
export { EmptyState } from './EmptyState';
export type { EmptyStateProps, EmptyStateIllustration } from './EmptyState';
// UIUX Dec-19 S5: the one-line empties.
export { EmptyRow, EmptyNote } from './Empty';
export type { EmptyRowProps, EmptyNoteProps } from './Empty';
export { StatusIcon, STATUS_ICON_KINDS } from './StatusIcon';
export type { StatusIconKind } from './StatusIcon';
export { statusTone, statusLabel, STATUS_TONE, unmappedStatuses } from './status-tone';
export type { Tone } from './status-tone';
// T-387 S6: the big state.
export { StatusHero } from './StatusHero';
export type { StatusHeroProps } from './StatusHero';
export * from './status-steps';
// T-412: the one danger button, two tiers (retype the name / an administrator's PIN).
export { ConfirmDestructive } from './ConfirmDestructive';
export type { ConfirmDestructiveProps } from './ConfirmDestructive';

export { SplitWorkspace } from './SplitWorkspace';

// UIUX Dec-19 S1: loading outlines.
export { SkeletonBlock, SkeletonTable, SkeletonRecord, SkeletonForm, SkeletonDashboard } from './Skeleton';

// T-448: forms live in modals; long help lives behind (?).
export { Dialog, FormModal } from './Dialog';
export type { DialogProps, DialogSize, FormModalProps } from './Dialog';
export { DialogActions } from './DialogActions';
export type { DialogActionsProps } from './DialogActions';
export { HelpTip } from './HelpTip';
export type { HelpTipProps } from './HelpTip';
// T-767 S1: signal icons, the generalised tip, the count chip.
export { SignalIcon, SIGNAL_KINDS, SIGNAL_NAMES } from './SignalIcon';
export type { SignalKind } from './SignalIcon';
export { SignalTip } from './SignalTip';
export type { SignalTipProps } from './SignalTip';
export { SignalCount } from './SignalCount';
export { DisclosureCard } from './DisclosureCard';
export { AttentionDisclosure } from './AttentionDisclosure';
export { SectionTabs } from './SectionTabs';
export type { SectionTabsProps, SectionTabItem } from './SectionTabs';
export { SaveBar } from './SaveBar';

// T-672 S3 -> T-674 S0: the one-look kit (compact list rows, tabs, store picker, toolbar, table, inline edit, switch, row actions, status, edit window, bulk bar).
export { Switch, SwitchTrack } from './Switch';
export { SwitchField } from './SwitchField';
export type { SwitchFieldProps } from './SwitchField';
export type { SwitchProps } from './Switch';
export { Segmented } from './Segmented';
export type { SegmentedProps } from './Segmented';
export { MenuRow, RowHead, Gap, cell, MENU_ROW_TAP } from './MenuRow';
export { RowActions, RowNameLink, SheetEditButton, openRowEdit } from './RowActions';
export type { RowControl, SheetItem } from './RowActions';
export { Toolbar } from './Toolbar';
export type { ToolbarProps } from './Toolbar';
export { StatusBadge } from './StatusBadge';
export type { SetupLine, StatusKind } from './StatusBadge';
export { StorePicker, PILL_MAX, SEARCH_MIN } from './StorePicker';
export type { StorePickerProps } from './StorePicker';
export { RememberStore } from './RememberStore';
export { Tabs, tabHref } from './Tabs';
export type { TabItem, TabsProps } from './Tabs';
export { DataTable } from './DataTable';
export type { DataColumn, DataTableProps, DataTableState } from './DataTable';
export { InlineCell } from './InlineCell';
export type { InlineCellProps } from './InlineCell';
export { EditDialog } from './EditDialog';
export type { EditDialogProps } from './EditDialog';
export { BulkBar } from './BulkBar';
export type { BulkBarProps } from './BulkBar';
// The page header is the shell's (it already sticks its buttons on top); the kit re-exports it so a page imports every piece from here.
export { PageHeader } from '../shell/Page';
export type { PageHeaderProps } from '../shell/Page';
export { Combobox } from './Combobox';
export type { ComboboxProps, ComboboxGroup, ComboboxOption } from './Combobox';
