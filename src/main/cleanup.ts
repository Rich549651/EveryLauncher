import { ConfigStore } from './config/store';
import { resolvePaths } from './paths';
import { SteamArtwork } from './steam/artwork';
import { arrangeCleanup } from './steam/cleanup-unit';
import { Ledger } from './steam/shortcuts/ledger';
import { SteamService } from './steam/shortcuts/service';

/** Runs without Electron, just before Steam starts: see `cleanup-unit.ts`. */
const paths = resolvePaths(process.env);
const artwork = new SteamArtwork(paths.steamRoot, paths.artworkRecords, {
  download: () => Promise.reject(new Error('unused')),
  crop: () => Buffer.alloc(0),
});
const steam = new SteamService(
  {
    ...paths,
    launcher: undefined,
    onRemoved: (account, appId) => artwork.remove(account, appId),
    // If something could not be removed, this tries again next time. Systemd is busy starting, so it is not reloaded.
    onWaiting: async (waiting) => waiting || arrangeCleanup(false, { program: undefined, units: paths.units, run: async () => ({ code: 0, stdout: '' }) }),
  },
  new ConfigStore(paths.config),
  new Ledger(paths.ledger),
);
steam.applyRemovals().then(
  ({ removed, waiting }) => console.log(`${removed} shortcuts removed, ${waiting} waiting`),
  (error: unknown) => console.error(error instanceof Error ? error.message : 'failed'),
);
