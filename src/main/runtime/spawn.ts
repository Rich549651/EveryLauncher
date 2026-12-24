import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { childEnv } from './env';

const SECRET = /((?:access_?|refresh_?|auth(?:orization)?_?)?(?:token|code|key|password|secret)["']?\s*[:=]\s*["']?|bearer\s+)[^\s"',}&]+/gi;

export function redact(line: string): string {
  return line.replace(SECRET, '$1[redacted]');
}

export interface RunOptions {
  env?: Record<string, string>;
  cwd?: string;
  signal?: AbortSignal;
  /**
   * For tools with worker processes: stop the whole group as Ctrl+C would, so it can save its
   * progress, and wait for it to exit. The result then resolves; check the signal afterwards.
   * `leader`: only tell the main process, for tools that stop their workers themselves.
   */
  graceful?: boolean | 'leader';
  /** For games: ignore stdout, and finish when the program exits even if a helper keeps running. */
  discardOutput?: boolean;
  /** Receives stderr lines, where tools report progress, with secrets already removed. */
  onLine?: (line: string) => void;
}

export interface RunResult {
  code: number;
  stdout: string;
}

export type Runner = (command: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>;

const STOP_TIMEOUT = 20_000;

/** Runs a program with an argument array. There is deliberately no shell option. */
export const run: Runner = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: childEnv(process.env, options.env),
      cwd: options.cwd,
      signal: options.graceful ? undefined : options.signal,
      detached: Boolean(options.graceful),
      shell: false,
      stdio: ['ignore', options.discardOutput ? 'ignore' : 'pipe', 'pipe'],
    });
    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      const kill = (signal: NodeJS.Signals, group = true) => {
        try {
          if (child.pid) process.kill(group ? -child.pid : child.pid, signal);
        } catch {
          // already gone
        }
      };
      kill('SIGINT', options.graceful !== 'leader');
      timer = setTimeout(() => kill('SIGKILL'), STOP_TIMEOUT);
    };
    if (options.graceful) {
      if (options.signal?.aborted) child.once('spawn', stop);
      else options.signal?.addEventListener('abort', stop, { once: true });
    }
    const output: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
    createInterface({ input: child.stderr! }).on('line', (line) => options.onLine?.(redact(line)));
    child.once('error', reject);
    child.once(options.discardOutput ? 'exit' : 'close', (code: number | null) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', stop);
      resolve({ code: code ?? -1, stdout: Buffer.concat(output).toString('utf8') });
    });
  });
