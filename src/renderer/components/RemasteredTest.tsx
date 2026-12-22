import { useState } from 'react';

import { api } from '~renderer/utils/api';

import RealmSwitch from './RealmSwitch';
import OptionalPatches from './OptionalPatches';
import Button from './styled/Button';

const RemasteredTest = ({ clientDir }: { clientDir?: string }) => {
	const saved = api.remastered.packs.useQuery(clientDir, { refetchOnMount: 'always' });
	const launch = api.remastered.play.useMutation();
	const [selected, setSelected] = useState<string[]>();
	const [launched, setLaunched] = useState(false);
	const enabled = selected ?? saved.data ?? [];

	return (
		<main className="flex min-h-0 grow select-none flex-col gap-4">
			<RealmSwitch />
			<OptionalPatches remastered={{
				enabled,
				setEnabled: value => {
					setSelected(value);
					setLaunched(false);
					launch.reset();
				},
				busy: saved.isFetching || launch.isLoading
			}} />
			<footer className="mt-auto flex items-center justify-between gap-4">
				<p role="status" className="text-sm text-textDark">
					{saved.error?.message ?? launch.error?.message ??
						(launched ? 'Remastered client closed.' : 'Patch selections apply when you click Play.')}
				</p>
				<Button
					primary
					loading={launch.isLoading}
					disabled={saved.isFetching || saved.isError}
					onClick={() => launch.mutate(enabled, { onSuccess: () => setLaunched(true) })}
				>
					Play
				</Button>
			</footer>
		</main>
	);
};

export default RemasteredTest;
