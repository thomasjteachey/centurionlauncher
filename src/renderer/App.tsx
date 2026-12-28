import { api } from './utils/api';
import WoWLogo from './assets/logo.png';
import LaunchPanel from './components/LaunchPanel';
import TopBar from './components/TopBar';
import IconSpinner from './components/styled/IconSpinner';
import RealmSwitch from './components/RealmSwitch';
import OptionalPatches from './components/OptionalPatches';
import RemasteredTest from './components/RemasteredTest';
import MadosTest from './components/MadosTest';
import { isLocalTestLauncher as remasteredTest, isMadosLauncher } from '~common/launcherMode';

const App = () => {
	const { data: preferences, isLoading } = api.preferences.get.useQuery();
	const { data: version } = api.general.version.useQuery();

	return (
		<div className={`relative flex grow flex-col gap-3 overflow-hidden border border-textDark/10 bg-dark ${isMadosLauncher ? 'px-8 pb-7 pt-12' : 'bg-cover bg-top bg-no-repeat p-[44px]'}`}>
			<TopBar remasteredTest={remasteredTest} />

			{isLoading ? (
				<div className="flex flex-grow items-center justify-center">
					<IconSpinner />
				</div>
			) : (
				<>
					<div className="flex select-none items-center gap-4 self-start">
						<img src={WoWLogo} alt="Logo" className="shrink-0" />
						<h1 className="text-2xl uppercase">
							{remasteredTest && !isMadosLauncher ? 'Centurion Remastered Test' : 'Centurion'}
						</h1>
					</div>

					{isMadosLauncher ? (
						<MadosTest key={JSON.stringify([preferences?.clientDir, preferences?.selectedRealm])}
							clientDir={preferences?.clientDir} selectedRealm={preferences?.selectedRealm} />
					) : remasteredTest ? (
						<RemasteredTest key={preferences?.clientDir} clientDir={preferences?.clientDir} />
					) : (
						<>
							<div className="flex min-h-0 flex-grow select-none flex-col items-center gap-2">
								<RealmSwitch />
								<OptionalPatches />
							</div>
							<LaunchPanel />
						</>
					)}
				</>
			)}

			{version && (
				<p className="absolute bottom-2 right-2 text-xs text-textDark">
					Launcher v{version}
				</p>
			)}
		</div>
	);
};

export default App;
