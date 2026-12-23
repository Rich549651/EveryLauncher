const DROP = new Set([
  // Injected by Steam (overlay and runtime) or by our own AppImage.
  'LD_LIBRARY_PATH', 'LD_PRELOAD', 'APPDIR', 'APPIMAGE', 'APPIMAGE_UUID', 'ARGV0', 'OWD',
  'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'PYTHONHOME', 'PYTHONPATH',
]);
const PATH_LISTS = ['PATH', 'XDG_DATA_DIRS'];

/** Environment for child processes, without libraries leaking in from Steam or the AppImage. */
export function childEnv(source: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) if (!DROP.has(key)) env[key] = value;
  const appDir = source['APPDIR'];
  if (appDir) {
    for (const key of PATH_LISTS) {
      const kept = env[key]?.split(':').filter((p) => p !== appDir && !p.startsWith(`${appDir}/`));
      if (kept) env[key] = kept.join(':');
    }
  }
  return { ...env, ...extra };
}
