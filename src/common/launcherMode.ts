import { PUBLIC_REALM_IDS, REALMS, type RealmId } from './constants';

export const isMadosRelease = import.meta.env.MODE === 'mados-release';
export const isMadosLauncher = isMadosRelease || import.meta.env.MODE === 'mados-test';
export const isLocalTestLauncher = isMadosLauncher || import.meta.env.MODE === 'remastered-test';
export const localTestTitle = isMadosLauncher ? 'Centurion Mados Test' : 'Centurion Remastered Test';

// The realms offered outside dev mode. One with its own Mados data pack needs
// the launcher that installs and loads that pack.
export const publicRealmIds: readonly RealmId[] = PUBLIC_REALM_IDS.filter(
	id => isMadosRelease || !REALMS[id].madosPacks
);
