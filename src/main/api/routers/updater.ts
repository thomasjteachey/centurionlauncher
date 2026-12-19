import path from 'node:path';

import { z } from 'zod';

import { FileMap } from '~common/constants';
import { getCompatibilityRuntime } from '~main/modules/compatibility';
import { addDefenderExclusions } from '~main/modules/defender';
import Preferences from '~main/modules/preferences';
import Updater from '~main/modules/updater';

import { createTRPCRouter, publicProcedure } from '../trpc';

export const updaterRouter = createTRPCRouter({
	invalidate: publicProcedure.mutation(() => Updater.invalidate()),
	verify: publicProcedure.mutation(() => Updater.verify()),
	update: publicProcedure
		.input(z.boolean().optional())
		.mutation(({ input }) => Updater.update(input)),
        observe: publicProcedure.subscription(() => Updater.observe()),
	// Windows Defender only exists on real Windows; under Wine/Proton the
	// button is hidden.
	canUseDefender: publicProcedure.query(async () => {
		const runtime = await getCompatibilityRuntime();
		return process.platform === 'win32' && !runtime.isWine;
	}),
	allowInDefender: publicProcedure.input(z.string()).mutation(async ({ input }) => {
		const meta = FileMap[input];
		const { clientDir } = Preferences.data;
		if (!meta?.defenderExclude?.length || !clientDir) {
			return { ok: false, message: 'Nothing to allow for this patch.' };
		}

		const paths = meta.defenderExclude.map(p =>
			path.win32.resolve(clientDir, p.replace(/\//g, '\\'))
		);
		const result = await addDefenderExclusions(paths);
		if (result.ok) await Updater.forgetPatch(input);
		return result;
	})
});
