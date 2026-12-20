import { EditableRecord } from '@/components/forms';
import { Field, FormGrid, Input, SwitchField } from '@/components/ui';
import { SETTINGS_LOBBY_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import type { LobbySettingsView } from '@shareat/domain';
import type { typedFor } from '@/lib/keep-typing';
import { setLobbySettingsAction } from './actions';
import { LOBBY_NO_ROW_NOTE, lobbyRows } from './lib';

const pickLobby = ({ enabled, paused, maxLiveEntries, birthdayEnabled, claimsEnabled, checkinsPerIpHour, entryTtlHours, partyMax }: LobbySettingsView) => ({ enabled, paused, maxLiveEntries, birthdayEnabled, claimsEnabled, checkinsPerIpHour, entryTtlHours, partyMax });

/**
 * T-741 S1: the store's lobby check-in record, in one Edit. Until now it was set only by runbook SQL; the POS Pause/Resume stays on the POS and writes the same Paused value.
 * Save is all-or-nothing, and writes only the values changed here (the Paused value the page loaded with is posted back so a POS Pause in between is not undone). A store with no record shows the defaults and the note below; the first Save creates the record.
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
        <EditableRecord action={setLobbySettingsAction} label="Lobby check-in" hidden={{ storeId, ...Object.fromEntries(Object.entries(pickLobby(lobby)).map(([k, v]) => [`orig_${k}`, String(v)])) }} typed={typed} rules={SETTINGS_LOBBY_RULES} quiet>
          <FormGrid>
            <SwitchField name="enabled" defaultOn={lobby.enabled} label="Check-in on at this store" />
            <div>
              <SwitchField name="paused" defaultOn={lobby.paused} label="Paused (no new check-ins)" />
              <p className="text-xs text-muted">The POS Pause button changes this too.</p>
            </div>
            <Field size="S" label="Most waiting parties" hint="A whole number from 1 to 500." rule={SETTINGS_LOBBY_RULES.maxLiveEntries}>
              <Input {...nativeAttrs(SETTINGS_LOBBY_RULES.maxLiveEntries)} defaultValue={String(lobby.maxLiveEntries)} className="w-full text-right" />
            </Field>
            <Field size="S" label="Check-ins from one network, an hour" hint="A whole number from 1 to 50. Guests on one Wi-Fi or one mobile carrier share a network, so set this higher at a busy store." rule={SETTINGS_LOBBY_RULES.checkinsPerIpHour}>
              <Input {...nativeAttrs(SETTINGS_LOBBY_RULES.checkinsPerIpHour)} defaultValue={String(lobby.checkinsPerIpHour)} className="w-full text-right" />
            </Field>
            <Field size="S" label="Hours a waiting party is kept" hint="From 1 to 12 hours. Applies to parties already waiting." rule={SETTINGS_LOBBY_RULES.entryTtlHours}>
              <Input {...nativeAttrs(SETTINGS_LOBBY_RULES.entryTtlHours)} defaultValue={String(lobby.entryTtlHours)} className="w-full text-right" />
            </Field>
            <Field size="S" label="Largest party" hint="A whole number from 1 to 30." rule={SETTINGS_LOBBY_RULES.partyMax}>
              <Input {...nativeAttrs(SETTINGS_LOBBY_RULES.partyMax)} defaultValue={String(lobby.partyMax)} className="w-full text-right" />
            </Field>
            <SwitchField name="birthdayEnabled" defaultOn={lobby.birthdayEnabled} label="Birthday songs on" />
            <SwitchField name="claimsEnabled" defaultOn={lobby.claimsEnabled} label="Discount claims on" />
          </FormGrid>
        </EditableRecord>
      )}
    </section>
  );
}
