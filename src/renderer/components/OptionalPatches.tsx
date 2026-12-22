import { Fragment, useState } from 'react';
import { ShieldCheck } from 'lucide-react';

import { activeOptionalPatches, FileMap, optionalPatchesConflict } from '~common/constants';
import { type UpdaterStatus } from '~main/types';
import { api } from '~renderer/utils/api';

import CheckboxInput from './form/CheckboxInput';
import IconSpinner from './styled/IconSpinner';
import TextButton from './styled/TextButton';

type RemasteredPacks = {
        enabled: string[];
        setEnabled: (enabled: string[]) => void;
        busy: boolean;
};

const OptionalPatches = ({ remastered }: { remastered?: RemasteredPacks }) => {
        const { data: pref } = api.preferences.get.useQuery(undefined, { enabled: !remastered });
        const setPref = api.preferences.set.useMutation();

        const invalidate = api.updater.invalidate.useMutation();
        const { data: canUseDefender } = api.updater.canUseDefender.useQuery(undefined, { enabled: !remastered });
        const allowInDefender = api.updater.allowInDefender.useMutation();
        const [defenderResult, setDefenderResult] = useState<
                Record<string, { ok: boolean; message: string }>
        >({});

        const [updaterState, setUpdaterState] = useState<UpdaterStatus['state']>('needsValidation');
        api.updater.observe.useSubscription(undefined, {
                enabled: !remastered,
                onData: data => setUpdaterState(data.state)
        });

        const isUpdaterBusy = updaterState === 'verifying' || updaterState === 'updating';
        const isMutating = setPref.isLoading || invalidate.isLoading;
        const isLoading = remastered?.busy ?? (isUpdaterBusy || isMutating);
        const selected = remastered?.enabled ?? pref?.optionalPatches ?? [];
        const patches = Object.entries(FileMap).filter(([, patch]) => patch.optional);
        if (remastered) {
                patches.push(['hd-players', {
                        extractPath: 'Data',
                        optional: true,
                        label: 'HD Player Models',
                        description: 'Higher resolution player character models'
                }]);
        }

        return (
                <>
                        <p className="text-lg">Optional patches:</p>
                        <div className="surface relative grid min-h-0 grid-cols-[1fr_auto] items-center gap-x-2 overflow-y-auto">
                                {isLoading && (
                                        <div className="absolute flex h-full w-full items-center justify-center bg-dark/50">
                                                <IconSpinner />
                                        </div>
                                )}
                                {patches.map(([patch, meta]) => {
                                                const enabled = selected.includes(patch) &&
                                                        (patch === 'hd-players' || activeOptionalPatches(selected).includes(patch));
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
                                                                                                const others = selected.filter(
                                                                                                p =>
                                                                                                        p !== patch &&
                                                                                                        !(v && optionalPatchesConflict(patch, p))
                                                                                        );
                                                                                                const next = v ? [...others, patch] : others;
                                                                                                if (remastered) {
                                                                                                        remastered.setEnabled(next);
                                                                                                        return;
                                                                                                }
                                                                                                await setPref.mutateAsync({ optionalPatches: next });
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
