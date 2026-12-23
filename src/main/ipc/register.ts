import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import type { Result } from '../../shared/domain';
import { requests, type Channel, type Request, type Responses } from '../../shared/ipc';
import { AppError } from '../errors';

export type Handlers = { [C in Channel]: (request: Request<C>) => Promise<Responses[C]> };

/** Validates the payload, runs the handler, and turns every failure into plain data. */
export async function dispatch<C extends Channel>(handlers: Handlers, channel: C, payload: unknown): Promise<Result<Responses[C]>> {
  const parsed = requests[channel].safeParse(payload);
  if (!parsed.success) {
    return { ok: false, error: { code: 'invalid-request', message: 'The request was not valid.', retryable: false } };
  }
  try {
    return { ok: true, data: await handlers[channel](parsed.data as Request<C>) };
  } catch (error) {
    if (error instanceof AppError) {
      return { ok: false, error: { code: error.code, message: error.message, retryable: error.retryable } };
    }
    // Name only: raw messages can contain paths or tokens.
    console.error(`[ipc] ${channel} failed: ${error instanceof Error ? error.name : 'unknown error'}`);
    return { ok: false, error: { code: 'internal', message: 'Something went wrong.', retryable: true } };
  }
}

export function registerIpc(handlers: Handlers, isTrusted: (event: IpcMainInvokeEvent) => boolean): void {
  for (const channel of Object.keys(requests) as Channel[]) {
    ipcMain.handle(channel, (event, payload: unknown) => {
      if (!isTrusted(event)) throw new Error('Untrusted sender');
      return dispatch(handlers, channel, payload);
    });
  }
}
