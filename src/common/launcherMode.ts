export const isMadosRelease = import.meta.env.MODE === 'mados-release';
export const isMadosLauncher = isMadosRelease || import.meta.env.MODE === 'mados-test';
export const isLocalTestLauncher = isMadosLauncher || import.meta.env.MODE === 'remastered-test';
export const localTestTitle = isMadosLauncher ? 'Centurion Mados Test' : 'Centurion Remastered Test';
