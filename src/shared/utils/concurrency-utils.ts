// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/** Concurrency primitives: bounded pool with pause / resume / cancel, abortable sleep, timeouts. */

export class CancelledError extends Error {
  constructor(message = 'cancelled') {
    super(message);
    this.name = 'CancelledError';
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancelledError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, message = 'timeout'): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Gives the main thread a chance to handle input and rendering. */
export async function yieldToMain(): Promise<void> {
  const sched = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (sched?.yield) {
    await sched.yield();
    return;
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export interface PoolProgress {
  done: number;
  total: number;
  failed: number;
}

/**
 * Runs `worker` over items with at most `concurrency` simultaneous executions.
 * Supports pause()/resume()/cancel(). Errors of single items never stop the pool.
 */
export class TaskPool<T> {
  private queue: T[] = [];
  private running = 0;
  private paused = false;
  private cancelled = false;
  private done = 0;
  private failed = 0;
  private total = 0;
  private idleResolvers: (() => void)[] = [];
  private resumeResolvers: (() => void)[] = [];
  readonly controller = new AbortController();

  constructor(
    private readonly worker: (item: T, signal: AbortSignal) => Promise<void>,
    private readonly concurrency: number,
    private readonly onProgress?: (p: PoolProgress) => void,
  ) {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError('concurrency must be >= 1');
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get isCancelled(): boolean {
    return this.cancelled;
  }

  get progress(): PoolProgress {
    return { done: this.done, total: this.total, failed: this.failed };
  }

  push(...items: T[]): void {
    if (this.cancelled) return;
    this.queue.push(...items);
    this.total += items.length;
    this.pump();
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    const resolvers = this.resumeResolvers.splice(0);
    resolvers.forEach((r) => r());
    this.pump();
  }

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    this.queue = [];
    this.controller.abort();
    this.resume();
    this.checkIdle();
  }

  /** Resolves when the queue is empty and no task is running (or after cancel). */
  whenIdle(): Promise<void> {
    if (this.running === 0 && (this.queue.length === 0 || this.cancelled)) return Promise.resolve();
    return new Promise((resolve) => this.idleResolvers.push(resolve));
  }

  private pump(): void {
    while (!this.paused && !this.cancelled && this.running < this.concurrency && this.queue.length > 0) {
      const item = this.queue.shift()!;
      this.running++;
      void this.run(item);
    }
    this.checkIdle();
  }

  private async run(item: T): Promise<void> {
    try {
      await this.worker(item, this.controller.signal);
    } catch {
      this.failed++;
    } finally {
      this.running--;
      this.done++;
      this.onProgress?.(this.progress);
      if (this.paused && !this.cancelled) {
        await new Promise<void>((resolve) => this.resumeResolvers.push(resolve));
      }
      this.pump();
    }
  }

  private checkIdle(): void {
    if (this.running === 0 && (this.queue.length === 0 || this.cancelled)) {
      const resolvers = this.idleResolvers.splice(0);
      resolvers.forEach((r) => r());
    }
  }
}

/** Serialises async critical sections (used by the service worker state store). */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(fn, fn);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

/** Throttle: at most one call per `ms`, the last call is always delivered. */
export function throttle<A extends unknown[]>(fn: (...args: A) => void, ms: number): ((...args: A) => void) & { flush: () => void } {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingArgs: A | null = null;
  const invoke = () => {
    timer = null;
    last = Date.now();
    const args = pendingArgs;
    pendingArgs = null;
    if (args) fn(...args);
  };
  const throttled = (...args: A) => {
    pendingArgs = args;
    const wait = ms - (Date.now() - last);
    if (wait <= 0) {
      if (timer) clearTimeout(timer);
      invoke();
    } else if (!timer) {
      timer = setTimeout(invoke, wait);
    }
  };
  throttled.flush = () => {
    if (timer) clearTimeout(timer);
    if (pendingArgs) invoke();
  };
  return throttled;
}
