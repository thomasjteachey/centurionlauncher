import { z } from 'zod';

import { PreferencesSchema } from '~common/schemas';
import { isMadosLauncher, isMadosRelease } from '~common/launcherMode';
import Preferences from '~main/modules/preferences';

import { createTRPCRouter, publicProcedure } from './trpc';
import { launcherRouter } from './routers/launcher';
import { updaterRouter } from './routers/updater';
import { generalRouter } from './routers/general';
import { preferencesRouter } from './routers/preferences';
import { launcherUpdaterRouter } from './routers/launcherUpdater';
import {
	getMadosClientDir, getRemasteredClientDir, isMadosClientDir, isRemasteredClientDir,
	madosClientMessage, madosRouter, remasteredRouter
} from './routers/remastered';

export const appRouter = createTRPCRouter({
	general: generalRouter,
	preferences: preferencesRouter,
	launcher: launcherRouter,
	launcherUpdater: launcherUpdaterRouter,
	updater: updaterRouter,
	remastered: remasteredRouter,
	mados: madosRouter
});

const getClientDir = isMadosLauncher ? getMadosClientDir : getRemasteredClientDir;
const isValidClientDir = isMadosLauncher ? isMadosClientDir : isRemasteredClientDir;
const getLocalTestPreferences = () => ({
	...Preferences.data,
	clientDir: getClientDir()
});

const localGeneralRoutes = {
	version: generalRouter.version,
	dragWindow: generalRouter.dragWindow,
	minimize: generalRouter.minimize,
	quit: generalRouter.quit,
	filePicker: generalRouter.filePicker
};

const localTestRoutes = {
	general: createTRPCRouter(localGeneralRoutes),
	preferences: createTRPCRouter({
		get: publicProcedure.query(getLocalTestPreferences),
		set: publicProcedure
			.input(PreferencesSchema.pick({
				clientDir: true,
				cleanWdb: true,
				borderlessFullscreen: true,
				reopenLauncher: true,
				rememberPosition: true,
				realmList: true,
				azerothcoreRealmList: true,
				selectedRealm: true
			}).partial().extend({
				realmList: z.string().trim().regex(/^[a-z0-9.:[\]_-]+$/i).optional(),
				azerothcoreRealmList: z.string().trim().regex(/^[a-z0-9.:[\]_-]+$/i).optional()
			}))
			.mutation(async ({ input }) => {
				if (input.clientDir !== undefined && !(await isValidClientDir(input.clientDir))) {
					throw new Error(isMadosLauncher ? madosClientMessage : 'Select a Remastered test folder with the updated launch script.');
				}
				Preferences.data = input;
				return getLocalTestPreferences();
			}),
		isValidClientDir: publicProcedure
			.input(z.string().optional())
			.query(({ input }) => isValidClientDir(input))
	})
};

export const remasteredTestRouter = createTRPCRouter({ ...localTestRoutes, remastered: remasteredRouter });
export const madosTestRouter = createTRPCRouter({ ...localTestRoutes, mados: madosRouter,
	...(isMadosRelease && {
		launcherUpdater: launcherUpdaterRouter,
		general: createTRPCRouter({ ...localGeneralRoutes, openLink: generalRouter.openLink })
	})
});

export type AppRouter = typeof appRouter;
