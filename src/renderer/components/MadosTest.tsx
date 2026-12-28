import { ArrowDownToLine, Play } from 'lucide-react';
import { useState } from 'react';

import { api } from '~renderer/utils/api';
import RealmSwitch from './RealmSwitch';
import { DEFAULT_REALM_ID, type RealmId } from '~common/constants';
import { isMadosRelease } from '~common/launcherMode';

const MadosTest = ({ clientDir, selectedRealm = DEFAULT_REALM_ID }: { clientDir?: string; selectedRealm?: RealmId }) => {
	const utils = api.useContext();
	const status = api.mados.status.useQuery({ clientDir, selectedRealm }, {
		refetchOnMount: 'always',
		refetchOnWindowFocus: 'always'
	});
	const launch = api.mados.play.useMutation({
		onError: () => { void utils.mados.status.invalidate(); }
	});
	const update = api.mados.update.useMutation({
		onSuccess: async () => {
			launch.reset();
			await utils.mados.status.invalidate();
		}
	});
	const progress = api.mados.progress.useQuery(undefined, {
		enabled: isMadosRelease && update.isLoading,
		refetchInterval: isMadosRelease && update.isLoading ? 700 : false,
		refetchIntervalInBackground: true
	});
	const [launcherReady, setLauncherReady] = useState(false);
	const [manualUrl, setManualUrl] = useState<string>();
	api.launcherUpdater.observe.useSubscription(undefined, {
		enabled: isMadosRelease,
		onData: state => {
			setLauncherReady(state.state === 'ready');
			setManualUrl(state.state === 'manualUpdate' ? state.downloadUrl : undefined);
		}
	});
	const launcherInstall = api.launcherUpdater.restartAndInstall.useMutation();
	const openLink = api.general.openLink.useMutation();
	const checking = status.isLoading || status.fetchStatus !== 'idle';
	const gameStatus = status.isSuccess && !checking ? status.data : undefined;
	const gameUpdate = gameStatus === 'update';
	const canPlay = gameStatus === 'play' || gameStatus === 'legacy';
	const launcherUpdate = launcherReady || !!manualUrl;
	const available = launcherUpdate || gameUpdate;
	const updateLabel = launcherUpdate ? 'Update Launcher' : 'Update Game';
	const busy = launch.isLoading || update.isLoading || launcherInstall.isLoading;
	const buttonLabel = launcherInstall.isLoading ? 'Updating Launcher\u2026' :
		update.isLoading ? 'Updating Game\u2026' :
		launch.isLoading ? 'Starting\u2026' :
		available ? updateLabel :
		canPlay ? 'Play' :
		checking ? 'Checking for updates\u2026' : undefined;
	const error = launcherInstall.error?.message ?? update.error?.message ?? launch.error?.message ?? status.error?.message;
	const showProgress = isMadosRelease && update.isLoading;
	const progressLabel = showProgress ? progress.data?.phase ?? 'Preparing game update' : undefined;
	const progressPercent = showProgress && progress.data?.total
		? Math.floor(progress.data.done * 100 / progress.data.total)
		: undefined;
	const message = error ?? progressLabel ?? (
		gameStatus === 'missing' ? 'Choose the client folder in Settings.' :
		gameStatus === 'legacy' ? 'Play opens your existing client on this system.' :
		gameStatus === 'unsupported' ? 'Mados needs a working Vulkan driver and English client data.' : ''
	);

	return (
		<main className="flex grow flex-col justify-end gap-3 pb-2">
			{isMadosRelease && (
				<div className="flex select-none flex-col gap-2">
					<RealmSwitch disabled={busy} dropUp hideWhenSingle />
				</div>
			)}
			<p role="status" className={error ? 'text-secondary' : 'text-textDark'}>
				{message}
				{!error && progressPercent !== undefined && <span aria-hidden="true"> ({progressPercent}%)</span>}
			</p>
			{showProgress && (
				<progress aria-label={progressLabel} className="update-progress"
					max={100} value={progressPercent} />
			)}
			{isMadosRelease && !launcherUpdate && (gameStatus === 'play' || gameUpdate) && (
				<button type="button" disabled={busy} className="self-end px-2 text-sm text-textDark hover:text-text disabled:opacity-50"
					onClick={() => { launch.reset(); update.mutate({ force: true }); }}>
					Force Update
				</button>
			)}
			{buttonLabel && (
				<button type="button" disabled={busy || (!available && !canPlay)}
					onClick={() => {
						if (launcherReady) {
							launcherInstall.mutate();
						} else if (manualUrl) {
							openLink.mutate(manualUrl);
						} else if (gameUpdate) {
							launch.reset();
							update.mutate();
						} else if (canPlay) {
							update.reset();
							launch.mutate();
						}
					}}
					className="flex w-full items-center justify-center gap-2 rounded-md bg-primary px-6 py-3 text-lg font-semibold text-dark hover:brightness-110 focus-visible:ring-2 focus-visible:ring-text disabled:opacity-50">
					{available && <ArrowDownToLine aria-hidden="true" size={19} />}
					{!available && canPlay && <Play aria-hidden="true" size={19} />}
					{buttonLabel}
				</button>
			)}
		</main>
	);
};

export default MadosTest;
