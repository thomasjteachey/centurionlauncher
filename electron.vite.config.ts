import { resolve } from 'path';

import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

const alias = {
	'~common': resolve('src/common'),
	'~main': resolve('src/main'),
	'~renderer': resolve('src/renderer'),
	'~build': resolve('build')
};

export default defineConfig({
	main: {
		resolve: { alias },
		define: {
			__MADOS_RELEASE__: JSON.stringify({
				version: process.env.CENTURION_MADOS_RELEASE_VERSION ?? '',
				manifestSHA256: process.env.CENTURION_MADOS_MANIFEST_SHA256 ?? ''
			}),
			// '' for the main build; 'legacy' from scripts/build-legacy.ps1.
			__LAUNCHER_CHANNEL__: JSON.stringify(
				process.env.CENTURION_LAUNCHER_CHANNEL ?? ''
			)
		},
		plugins: [externalizeDepsPlugin()]
	},
	preload: {
		plugins: [externalizeDepsPlugin()]
	},
	renderer: {
		resolve: { alias },
		plugins: [react()]
	}
});
