// Optional packs the launcher no longer offers (2026-12-19): Lumenveil (D3D9
// fog/lights mod) and WowPadX (WowPad controller mod; Centurion's own gamepad
// support in client-tweaks replaces it). Both installed a version.dll proxy
// beside Wow.exe, which keeps loading until something deletes it, so every
// client that ever had them is cleaned up here: the files in the client, the
// copies parked in .launcher/cached/<name> while the toggle was off, and the
// launcher's records of them.
//
// version.dll is deleted only when it is one of the two DLLs these packs
// shipped (SHA-256 below): a player may have put another mod's version.dll
// there since.
type RetiredPatch = {
	/** Files in the client folder, as the pack installed them. */
	files: string[];
	/** Folders (relative to the client) that belonged to the pack alone. */
	dirs: string[][];
};

export const RETIRED_PATCHES: Record<string, RetiredPatch> = {
	lumenveil: {
		files: [
			'version.dll',
			'CoAVolFog.dll',
			'CoAVolFog.ini',
			'CoAVolFog-regions.ini',
			'CoAVolFog.log',
			'lampdata.bin',
			'liquiddata.bin',
			'Lumenveil-Setup.cmd',
			'Lumenveil-Uninstall.cmd'
		],
		dirs: [['Lumenveil']]
	},
	wowpadx: {
		files: ['version.dll', 'wowpad.ini', 'wowpad.log'],
		dirs: [['Interface', 'AddOns', 'WowPad']]
	},
	'hd-misc': {
		files: ['Data/patch-L.MPQ'],
		dirs: []
	}
};

export const RETIRED_DLL_SHA256 = new Set([
	'cc7e3045fca1ba0694d11d09e89723f58ff836eedebc09755414ab95a2fa925a', // Lumenveil 0.1.1
	'bf24eb36348f25fd63cd9022f1059013810329307207b0106cb7827f7964e258' // WowPad 1.4.2
]);
