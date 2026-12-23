import { setTimeout as sleep } from 'node:timers/promises';
import type { Game, StoreCapabilities, StoreId, StoreState } from '../../../shared/domain';
import { AppError } from '../../errors';
import type { InstalledGame, JobContext, StoreAdapter } from '../adapter';

interface MockConfig {
  id: StoreId;
  name: string;
  clientName: string;
  capabilities: StoreCapabilities;
  initial: StoreState;
  titles: string[];
}

const GB = 1024 ** 3;

function mockStore(config: MockConfig): StoreAdapter {
  const usesPrefix = config.capabilities.install === 'via-launcher';
  let state = config.initial;
  const games: Game[] = config.titles.map((title, i) => ({
    ref: { store: config.id, id: `demo-${i + 1}` },
    title,
    installed: !config.capabilities.ownedLibrary || i % 4 === 0,
    sizeBytes: (3 + ((i * 7) % 60)) * GB,
  }));
  const find = (id: string) => {
    const game = games.find((g) => g.ref.id === id);
    if (!game) throw new AppError('not-found', 'That game is not in your library.');
    return game;
  };
  const work = async (ctx: JobContext, steps: number) => {
    for (let i = 1; i <= steps; i++) {
      await sleep(150, undefined, { signal: ctx.signal });
      if (config.capabilities.progress) ctx.progress(i / steps);
    }
  };

  return {
    id: config.id,
    name: config.name,
    clientName: config.clientName,
    demo: true,
    capabilities: config.capabilities,
    getStatus: async () => ({ state }),
    auth: {
      begin: async () =>
        usesPrefix
          ? { kind: 'launcher-window', instructions: `${config.clientName} would open here. Sign in there, then continue.` }
          : { kind: 'code', instructions: 'A browser would open here. Demo mode accepts any code.' },
      complete: async ({ code }) => {
        if (!usesPrefix && !code) throw new AppError('invalid-request', 'Enter the code first.');
        state = 'ready';
        return { state };
      },
      signOut: async () => {
        state = 'signed-out';
      },
    },
    getLibrary: async () => games.map((g) => ({ ...g })),
    scanInstalled: async () => games.filter((g): g is InstalledGame => g.installed).map((g) => ({ ...g })),
    installInfo: async (ref) => ({ downloadBytes: (find(ref.id).sizeBytes ?? 0) / 2, installBytes: 1024 ** 2 }),
    install: async (ref, _options, ctx) => {
      const game = find(ref.id);
      await work(ctx, 40);
      game.installed = true;
    },
    uninstall: async (ref, ctx) => {
      const game = find(ref.id);
      await work(ctx, 5);
      game.installed = false;
    },
    launch: async (ref, ctx) => {
      find(ref.id);
      await work(ctx, 10);
      return { exitCode: 0 };
    },
    ...(usesPrefix && {
      setup: {
        install: async (ctx) => {
          await work(ctx, 10);
          state = 'signed-out';
        },
        repair: (ctx) => work(ctx, 10),
      },
    }),
  };
}

const viaLauncher: StoreCapabilities = {
  ownedLibrary: false, install: 'via-launcher', uninstall: 'via-launcher', launch: true, progress: false,
};

/** Invented titles only, so demo data can never be mistaken for a real library. */
export function createMockStores(epicState: StoreState = 'ready'): StoreAdapter[] {
  return [
    mockStore({
      id: 'epic', name: 'Epic Games', clientName: 'Epic Games', initial: epicState,
      capabilities: { ownedLibrary: true, install: 'managed', uninstall: 'managed', launch: true, progress: true },
      titles: [
        'Amber Circuit', 'Ashen Harbor', 'Beacon Nine', 'Bramble & Bone', 'Cinderline', 'Clockwork Tide',
        'Copper Saints', 'Drift Meridian', 'Echo Foundry', 'Emberwild', 'Farlight Station', 'Frostbound Relay',
        'Glass Orchard', 'Gravel Kings', 'Hollow Signal', 'Iron Lanterns', 'Juniper Falls', 'Kestrel Run',
        'Lumen Drift', 'Marrow Keep', 'Neon Almanac', 'Oathwater', 'Paper Comets', 'Quarry Lights',
      ],
    }),
    mockStore({
      id: 'ea', name: 'EA', clientName: 'EA App', initial: 'needs-setup', capabilities: viaLauncher,
      titles: ['Rally Horizon Zero-Six', 'Salt Division', 'Stadium Legends', 'Tundra Protocol', 'Umbra Squad', 'Velvet Racers', 'Wardens of Aeon', 'Zephyr League'],
    }),
    mockStore({
      id: 'ubisoft', name: 'Ubisoft', clientName: 'Ubisoft Connect', initial: 'signed-out', capabilities: viaLauncher,
      titles: ['Atlas of Thieves', 'Banner & Blade', 'Crescent Outpost', 'Dune Cartographer', 'Fable Harbor', 'Midnight Parkour', 'Siegeworks', 'The Ninth Province'],
    }),
  ];
}
