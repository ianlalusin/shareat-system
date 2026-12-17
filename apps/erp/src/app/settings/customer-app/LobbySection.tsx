import { EditableRecord } from '@/components/forms';
import { Field, FormGrid, Input, SwitchField } from '@/components/ui';
import { SETTINGS_LOBBY_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import type { LobbySettingsView } from '@shareat/domain';
import type { typedFor } from '@/lib/keep-typing';
import { setLobbySettingsAction } from './actions';
import { LOBBY_NO_ROW_NOTE, lobbyRows } from './lib';

/**
 * T-741 S1: the store's lobby check-in record, in one Edit. Until now it was set only by runbook SQL; the POS Pause/Resume stays on the POS and writes the same Paused value.
 * Save is all-or-nothing. A store with no record shows the defaults and the note below; the first Save creates the record.
 */
export function LobbySection({ storeId, lobby, canManage, typed }: { storeId: string; lobby: LobbySettingsView; canManage: boolean; typed: ReturnType<typeof typedFor> }) {
  return (
    <section data-lobby-settings className="space-y-2 rounded-lg border border-surface-border p-4">
      <h2 className="font-medium">Lobby check-in</h2>
      {!lobby.hasRow && <p className="text-sm">{LOBBY_NO_ROW_NOTE}</p>}
      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
        {lobbyRows(lobby).map((r) => (
          <div key={r.label}>
            <dt className="text-muted">{r.label}</dt>
            <dd>{r.value}</dd>
          </div>
        ))}
      </dl>
      {canManage && (
        <EditableRecord action={setLobbySettingsAction} label="Lobby check-in" hidden={{ storeId }} typed={typed} rules={SETTINGS_LOBBY_RULES} quiet>
          <FormGrid>
            <SwitchField name="enabled" defaultOn={lobby.enabled} label="Check-in on at this store" />
            <SwitchField name="paused" defaultOn={lobby.paused} label="Paused (no new check-ins)" />
            <Field size="S" label="Most waiting parties" hint="A whole number from 1 to 500." rule={SETTINGS_LOBBY_RULES.maxLiveEntries}>
              <Input {...nativeAttrs(SETTINGS_LOBBY_RULES.maxLiveEntries)} defaultValue={String(lobby.maxLiveEntries)} className="w-full text-right" />
            </Field>
            <SwitchField name="birthdayEnabled" defaultOn={lobby.birthdayEnabled} label="Birthday songs on" />
            <SwitchField name="claimsEnabled" defaultOn={lobby.claimsEnabled} label="Discount claims on" />
          </FormGrid>
        </EditableRecord>
      )}
    </section>
  );
}
