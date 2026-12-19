import { Fragment, useState } from 'react';
import { ShieldCheck } from 'lucide-react';

import { activeOptionalPatches, FileMap, optionalPatchesConflict } from '~common/constants';
import { type UpdaterStatus } from '~main/types';
import { api } from '~renderer/utils/api';

import CheckboxInput from './form/CheckboxInput';
import IconSpinner from './styled/IconSpinner';
import TextButton from './styled/TextButton';

const OptionalPatches = () => {
        const { data: pref } = api.preferences.get.useQuery();
        const setPref = api.preferences.set.useMutation();

        const invalidate = api.updater.invalidate.useMutation();
        const { data: canUseDefender } = api.updater.canUseDefender.useQuery();
        const allowInDefender = api.updater.allowInDefender.useMutation();
        const [defenderResult, setDefenderResult] = useState<
                Record<string, { ok: boolean; message: string }>
        >({});

        const [updaterState, setUpdaterState] = useState<UpdaterStatus['state']>('needsValidation');
        api.updater.observe.useSubscription(undefined, {
                onData: data => setUpdaterState(data.state)
        });

        const isUpdaterBusy = updaterState === 'verifying' || updaterState === 'updating';
        const isMutating = setPref.isLoading || invalidate.isLoading;
        const isLoading = isUpdaterBusy || isMutating;

        return (
                <>
                        <p className="text-lg">Optional patches:</p>
                        <div className="surface relative grid min-h-0 grid-cols-[1fr_auto] items-center gap-x-2 overflow-y-auto">
                                {isLoading && (
                                        <div className="absolute flex h-full w-full items-center justify-center bg-dark/50">
                                                <IconSpinner />
                                        </div>
                                )}
                                {Object.entries(FileMap)
                                        .filter(v => v[1].optional)
                                        .map(([patch, meta]) => {
                                                const enabled = activeOptionalPatches(pref?.optionalPatches ?? []).includes(patch);
                                                const result = defenderResult[patch];
                                                // Windows Defender quarantines some of these files on sight. The
                                                // player opts in here and Windows asks for permission (UAC). It
                                                // sits beside the label so the list does not grow a row.
                                                const showDefender =
                                                        enabled && !!canUseDefender && !!meta.defenderExclude?.length;
                                                return (
                                                        <Fragment key={patch}>
                                                                <div className="flex items-center">
                                                                        <CheckboxInput
                                                                                value={enabled}
                                                                                setValue={async v => {
                                                                                        if (isLoading) return;
                                                                                        // Turning one on turns off any it conflicts with
                                                                                        // (Lumenveil and WowPadX share version.dll).
                                                                                        const others = (pref?.optionalPatches ?? []).filter(
                                                                                                p =>
                                                                                                        p !== patch &&
                                                                                                        !(v && optionalPatchesConflict(patch, p))
                                                                                        );
                                                                                        await setPref.mutateAsync({
                                                                                                optionalPatches: v ? [...others, patch] : others
                                                                                        });
                                                                                        await invalidate.mutateAsync();
                                                                                }}
                                                                                label={meta.label ?? patch}
                                                                        />
                                                                        {showDefender && (
                                                                                <TextButton
                                                                                        icon={ShieldCheck}
                                                                                        size={14}
                                                                                        className="whitespace-nowrap py-0 text-xs text-primary"
                                                                                        loading={allowInDefender.isLoading}
                                                                                        disabled={isLoading}
                                                                                        onClick={async () => {
                                                                                                const r = await allowInDefender
                                                                                                        .mutateAsync(patch)
                                                                                                        .catch(e => ({
                                                                                                                ok: false,
                                                                                                                message: e instanceof Error ? e.message : String(e)
                                                                                                        }));
                                                                                                setDefenderResult(prev => ({ ...prev, [patch]: r }));
                                                                                        }}
                                                                                >
                                                                                        Allow in Defender
                                                                                </TextButton>
                                                                        )}
                                                                </div>
                                                                {showDefender && result ? (
                                                                        <p
                                                                                className={
                                                                                        result.ok
                                                                                                ? 'text-xs text-text'
                                                                                                : 'text-xs text-secondary'
                                                                                }
                                                                        >
                                                                                {result.message}
                                                                        </p>
                                                                ) : (
                                                                        <p className={enabled && meta.enabledHint ? 'text-xs text-text' : 'text-xs text-textDark'}>
                                                                                {(enabled && meta.enabledHint) || meta.description}
                                                                        </p>
                                                                )}
                                                        </Fragment>
                                                );
                                        })}
                        </div>
                </>
        );
};

export default OptionalPatches;
