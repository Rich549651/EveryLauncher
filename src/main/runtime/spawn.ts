import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { childEnv } from './env';

const SECRET = /((?:access_?|refresh_?|auth(?:orization)?_?)?(?:token|code|key|password|secret)["']?\s*[:=]\s*["']?|bearer\s+)[^\s"',}&]+/gi;

export function redact(line: string): string {
  return line.replace(SECRET, '$1[redacted]');
}

export interface RunOptions {
  env?: Record<string, string>;
  signal?: AbortSignal;
  /** Receives output lines with secrets already removed. */
  onLine?: (line: string) => void;
}

/** Runs a program with an argument array. There is deliberately no shell option. */
export function run(command: string, args: readonly string[], options: RunOptions = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: childEnv(process.env, options.env),
      signal: options.signal,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on('line', (line) => options.onLine?.(redact(line)));
    }
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? -1));
  });
}
