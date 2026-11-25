import pkg from '../package.json' with { type: 'json' };

/** rpforge's own version (independent of React Portal's; compatibility is the Forge API level, compat.ts). */
export const VERSION: string = pkg.version;
