import { useState } from 'react';

import logo from '~renderer/assets/logo.png';
import { api } from '~renderer/utils/api';

import OptionalPatches from './OptionalPatches';
import Button from './styled/Button';

const RemasteredTest = () => {
	const saved = api.remastered.packs.useQuery();
	const launch = api.remastered.play.useMutation();
	const [selected, setSelected] = useState<string[]>();
	const [launched, setLaunched] = useState(false);
	const enabled = selected ?? saved.data ?? [];

	return (
		<main className="flex grow flex-col gap-4 overflow-auto border border-textDark/10 bg-dark p-8">
			<header className="flex items-center gap-4">
				<img src={logo} alt="" />
				<h1 className="text-2xl">Centurion Remastered Test</h1>
			</header>
			<OptionalPatches remastered={{
				enabled,
				setEnabled: value => {
					setSelected(value);
					setLaunched(false);
					launch.reset();
				},
				busy: saved.isLoading || launch.isLoading
			}} />
			<footer className="mt-auto flex items-center justify-between gap-4">
				<p role="status" className="text-sm text-textDark">
					{saved.error?.message ?? launch.error?.message ??
						(launched ? 'Remastered client started.' : 'Patch selections apply when you click Play.')}
				</p>
				<Button
					primary
					loading={launch.isLoading}
					disabled={saved.isLoading || saved.isError}
					onClick={() => launch.mutate(enabled, { onSuccess: () => setLaunched(true) })}
				>
					Play
				</Button>
			</footer>
		</main>
	);
};

export default RemasteredTest;
