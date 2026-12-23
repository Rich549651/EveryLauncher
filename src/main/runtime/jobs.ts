import { randomUUID } from 'node:crypto';
import type { GameRef, Job, JobKind, StoreId } from '../../shared/domain';
import { AppError } from '../errors';
import { SaveQuestionError } from '../saves/sync';
import type { JobContext } from '../stores/adapter';

const KEEP_FINISHED = 20;

export interface JobRequest {
  kind: JobKind;
  label: string;
  store: StoreId;
  game?: GameRef;
}

export class JobManager {
  private readonly jobs = new Map<string, { job: Job; abort: AbortController }>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly notify: (jobs: Job[]) => void,
    private readonly throttleMs = 100,
  ) {}

  list(): Job[] {
    return [...this.jobs.values()].map(({ job }) => ({ ...job }));
  }

  /** `after` runs when the job has ended in any way. */
  start(request: JobRequest, work: (ctx: JobContext) => Promise<unknown>, after?: () => unknown): string {
    const clash = [...this.jobs.values()].some(
      ({ job }) => job.state === 'running' && job.store === request.store && job.game?.id === request.game?.id,
    );
    if (clash) throw new AppError('conflict', `${request.label} is already in progress.`);

    if (request.kind === 'launch') {
      const other = [...this.jobs.values()].find(({ job }) => job.state === 'running' && job.kind === 'launch');
      if (other) throw new AppError('conflict', `${other.job.label} is still running. Close it first.`);
    }

    const job: Job = { ...request, id: randomUUID(), state: 'running' };
    const abort = new AbortController();
    this.jobs.set(job.id, { job, abort });
    this.changed();

    const context: JobContext = {
      signal: abort.signal,
      progress: (value) => {
        if (job.state !== 'running') return;
        job.progress = Math.min(1, Math.max(0, value));
        this.changed();
      },
      log: () => {},
      stage: (text) => {
        if (text) job.stage = text;
        else delete job.stage;
        this.changed();
      },
    };
    Promise.resolve()
      .then(() => {
        abort.signal.throwIfAborted(); // cancelled before it started
        return work(context);
      })
      .then(
        () => (job.state = abort.signal.aborted ? 'cancelled' : 'done'),
        (error: unknown) => {
          job.state = abort.signal.aborted ? 'cancelled' : 'failed';
          if (job.state === 'failed' && error instanceof SaveQuestionError) job.question = error.question;
          if (job.state === 'failed') job.error = error instanceof AppError ? error.message : 'Something went wrong.';
        },
      )
      .finally(() => {
        delete job.stage;
        this.prune();
        this.changed();
        after?.();
      });
    return job.id;
  }

  isActive(game: GameRef): boolean {
    return [...this.jobs.values()].some(({ job }) => job.state === 'running' && job.store === game.store && job.game?.id === game.id);
  }

  cancel(id: string): void {
    const entry = this.jobs.get(id);
    if (!entry) throw new AppError('not-found', 'That job no longer exists.');
    entry.abort.abort();
  }

  cancelAll(): void {
    for (const { abort } of this.jobs.values()) abort.abort();
  }

  private prune(): void {
    const finished = [...this.jobs.values()].filter(({ job }) => job.state !== 'running');
    for (const { job } of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) this.jobs.delete(job.id);
  }

  private changed(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.notify(this.list());
    }, this.throttleMs);
  }
}
