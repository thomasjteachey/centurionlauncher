import { Download, FolderPen } from 'lucide-react';
import { useEffect, useState } from 'react';

import { isLocalTestLauncher as remasteredTest, isMadosLauncher, isMadosRelease } from '~common/launcherMode';
import { api } from '~renderer/utils/api';
import {
        DEFAULT_AZEROTHCORE_REALMLIST,
        DEFAULT_LAUNCHER_UPDATE_URL,
        DEFAULT_REALMLIST
} from '~common/constants';

import TextButton from './styled/TextButton';
import CheckboxInput from './form/CheckboxInput';
import DialogButton from './styled/DialogButton';
import ClientDirDialog from './ClientDirDialog';
import CloseButton from './styled/CloseButton';

type Props = { close: () => void };

const PreferencesDialog = ({ close }: Props) => {
        const { data: pref } = api.preferences.get.useQuery();
        const setPref = api.preferences.set.useMutation();

        const update = api.updater.update.useMutation();

        const [launcherUpdateUrl, setLauncherUpdateUrl] = useState('');
        const [realmList, setRealmList] = useState('');
        const [azerothcoreRealmList, setAzerothcoreRealmList] = useState('');

        useEffect(() => {
                setLauncherUpdateUrl(pref?.launcherUpdateUrl ?? DEFAULT_LAUNCHER_UPDATE_URL);
        }, [pref?.launcherUpdateUrl]);

        useEffect(() => {
                setRealmList(pref?.realmList ?? DEFAULT_REALMLIST);
        }, [pref?.realmList]);

        useEffect(() => {
                setAzerothcoreRealmList(
                        pref?.azerothcoreRealmList ?? DEFAULT_AZEROTHCORE_REALMLIST
                );
        }, [pref?.azerothcoreRealmList]);

        const persistLauncherUpdateUrl = async () => {
                const trimmed = launcherUpdateUrl.trim();
                if (!pref) return;
                if (!trimmed) {
                        setLauncherUpdateUrl(pref.launcherUpdateUrl);
                        return;
                }

                if (trimmed === pref.launcherUpdateUrl) return;

                try {
                        const updated = await setPref.mutateAsync({
                                launcherUpdateUrl: trimmed
                        });
                        setLauncherUpdateUrl(updated.launcherUpdateUrl);
                } catch (error) {
                        setLauncherUpdateUrl(pref.launcherUpdateUrl);
                        console.error(error);
                }
        };

        const persistRealmList = async () => {
                const trimmed = realmList.trim();
                if (!pref) return;
                if (!trimmed) {
                        setRealmList(pref.realmList);
                        return;
                }

                if (trimmed === pref.realmList) return;

                try {
                        const updated = await setPref.mutateAsync({
                                realmList: trimmed
                        });
                        setRealmList(updated.realmList);
                } catch (error) {
                        setRealmList(pref.realmList);
                        console.error(error);
                }
        };

        const persistAzerothcoreRealmList = async () => {
                const trimmed = azerothcoreRealmList.trim();
                if (!pref) return;
                if (!trimmed) {
                        setAzerothcoreRealmList(pref.azerothcoreRealmList);
                        return;
                }

                if (trimmed === pref.azerothcoreRealmList) return;

                try {
                        const updated = await setPref.mutateAsync({
                                azerothcoreRealmList: trimmed
                        });
                        setAzerothcoreRealmList(updated.azerothcoreRealmList);
                } catch (error) {
                        setAzerothcoreRealmList(pref.azerothcoreRealmList);
                        console.error(error);
                }
        };

        const utils = api.useContext();
        const filePicker = api.general.filePicker.useMutation();
        const stageUpdate = api.mados.stageUpdate.useMutation({
                onSuccess: () => utils.mados.status.invalidate()
        });
        const chooseUpdate = async () => {
                const result = await filePicker.mutateAsync({
                        title: 'Choose a Mados test build',
                        properties: ['openFile'],
                        filters: [{ name: 'Windows executable', extensions: ['exe'] }]
                });
                if (!result.canceled) stageUpdate.mutate(result.path[0]);
        };

        const inputClassName =
                'rounded border border-text bg-dark/60 p-2 text-sm text-text placeholder:text-textDark focus:border-primary focus:outline-none';

        return (
                <div className={isMadosLauncher ? "dialog max-h-[calc(100vh_-_28px)] w-[calc(100%_-_28px)] max-w-[400px] overflow-y-auto" : "dialog"}>
                        <CloseButton close={close} />
                        <h2 className="color mb-2 text-xl">Settings</h2>

			<div className="flex w-full flex-col">
				<h3 className="color text-lg">Game</h3>
				<div className="flex w-full items-center gap-2 pl-2">
					<span className="shrink-0">Install directory:</span>
					<span
						title={pref?.clientDir}
						className="min-w-0 shrink grow overflow-hidden text-ellipsis text-textDark"
					>
						{pref?.clientDir ? pref?.clientDir : 'Not selected'}
					</span>
					<DialogButton
						dialog={close => <ClientDirDialog close={close} />}
						clickAway={pref?.isPortable}
					>
						{open => (
							<TextButton icon={FolderPen} onClick={open}>
								Change
							</TextButton>
						)}
					</DialogButton>
				</div>
                                <CheckboxInput
                                        value={pref?.cleanWdb ?? false}
                                        setValue={v => setPref.mutateAsync({ cleanWdb: v })}
                                        label="Clean WDB on each launch"
                                />
                                {!isMadosLauncher && (
                                        <CheckboxInput
                                                value={pref?.borderlessFullscreen ?? true}
                                                setValue={v =>
                                                        setPref.mutateAsync({ borderlessFullscreen: v })
                                                }
                                                label={remasteredTest
                                                        ? 'Borderless fullscreen (HD client)'
                                                        : 'Borderless fullscreen when maximized (turn off for Mac / Proton)'}
                                        />
                                )}
                                <div className="mt-3 flex flex-col gap-1 pl-2">
                                        <label htmlFor="realm-list" className="text-sm text-text">
                                                Trinitycore realmlist server
                                        </label>
                                        <input
                                                id="realm-list"
                                                className={inputClassName}
                                                value={realmList}
                                                onChange={event => setRealmList(event.target.value)}
                                                onBlur={persistRealmList}
                                                onKeyDown={event => {
                                                        if (event.key === 'Enter') {
                                                                event.preventDefault();
                                                                event.currentTarget.blur();
                                                        }
                                                }}
                                                placeholder={DEFAULT_REALMLIST}
                                        />
                                        <label
                                                htmlFor="azerothcore-realm-list"
                                                className="mt-2 text-sm text-text"
                                        >
                                                AzerothCore realmlist server
                                        </label>
                                        <input
                                                id="azerothcore-realm-list"
                                                className={inputClassName}
                                                value={azerothcoreRealmList}
                                                onChange={event =>
                                                        setAzerothcoreRealmList(event.target.value)
                                                }
                                                onBlur={persistAzerothcoreRealmList}
                                                onKeyDown={event => {
                                                        if (event.key === 'Enter') {
                                                                event.preventDefault();
                                                                event.currentTarget.blur();
                                                        }
                                                }}
                                                placeholder={DEFAULT_AZEROTHCORE_REALMLIST}
                                        />
                                </div>
                        </div>

                        {isMadosLauncher && !isMadosRelease && (
                                <div className="flex flex-col">
                                        <h3 className="color text-lg">Update</h3>
                                        <TextButton icon={Download} loading={stageUpdate.isLoading || filePicker.isLoading}
                                                onClick={() => { void chooseUpdate().catch(() => {}); }}>
                                                Choose test build
                                        </TextButton>
                                        {(stageUpdate.error || filePicker.error || stageUpdate.isSuccess) && (
                                                <p role="status" className="pl-2 text-sm text-textDark">
                                                        {stageUpdate.error?.message ?? filePicker.error?.message ??
                                                                (stageUpdate.data ? 'Update ready.' : 'This build is already installed.')}
                                                </p>
                                        )}
                                </div>
                        )}

                        <div className="flex flex-col">
                                <h3 className="color text-lg">Launcher</h3>
                                <CheckboxInput
					value={pref?.reopenLauncher ?? false}
					setValue={v => setPref.mutateAsync({ reopenLauncher: v })}
					label="Reopen launcher after WoW closes"
				/>
                                <CheckboxInput
                                        value={pref?.rememberPosition ?? false}
                                        setValue={v => setPref.mutateAsync({ rememberPosition: v })}
                                        label="Remember position & size of launcher window"
                                />
                                {!isMadosLauncher && (
                                        <>
                                                <div className="mt-3 flex flex-col gap-1 pl-2">
                                                        <label
                                                                htmlFor="launcher-update-url"
                                                                className="text-sm text-text"
                                                        >
                                                                Game update server
                                                        </label>
                                                        <input
                                                                id="launcher-update-url"
                                                                className={inputClassName}
                                                                value={launcherUpdateUrl}
                                                                disabled={remasteredTest}
                                                                onChange={event =>
                                                                        setLauncherUpdateUrl(event.target.value)
                                                                }
                                                                onBlur={persistLauncherUpdateUrl}
                                                                onKeyDown={event => {
                                                                        if (event.key === 'Enter') {
                                                                                event.preventDefault();
                                                                                event.currentTarget.blur();
                                                                        }
                                                                }}
                                                                placeholder={DEFAULT_LAUNCHER_UPDATE_URL}
                                                        />
                                                        <span className="text-xs text-textDark">
                                                                {remasteredTest
                                                                        ? 'This HD test uses locally installed patch packs.'
                                                                        : 'Changing this will automatically recheck for game updates.'}
                                                        </span>
                                                </div>
                                                <TextButton
                                                        icon={Download}
                                                        disabled={remasteredTest}
                                                        aria-disabled={remasteredTest}
                                                        onClick={() => {
                                                                if (remasteredTest) return;
                                                                close();
                                                                update.mutateAsync(true);
                                                        }}
                                                >
                                                        Force update
                                                </TextButton>
                                        </>
                                )}

			</div>
		</div>
	);
};

export default PreferencesDialog;
