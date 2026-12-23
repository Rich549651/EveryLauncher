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
  /** Receives stderr lines, where tools report progress, with secrets already removed. */
  onLine?: (line: string) => void;
}

export interface RunResult {
  code: number;
  stdout: string;
}

export type Runner = (command: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>;

/** Runs a program with an argument array. There is deliberately no shell option. */
export const run: Runner = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: childEnv(process.env, options.env),
      signal: options.signal,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const output: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    createInterface({ input: child.stderr }).on('line', (line) => options.onLine?.(redact(line)));
    child.once('error', reject);
    child.once('close', (code) => resolve({ code: code ?? -1, stdout: Buffer.concat(output).toString('utf8') }));
  });
