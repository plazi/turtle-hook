/**
 * Files whose update failed, carried over into later jobs until they succeed.
 *
 * A job only ever sees the files its commit range touched. A file that failed
 * because the endpoint was briefly unavailable ("no leader", a 5xx) would
 * otherwise stay stale until some later commit happens to touch it again, which
 * for most treatments is never. So failed files are remembered on disk and
 * retried with every following job.
 *
 * What is retried is the file, not the action that failed: by the time of the
 * retry the file may have been changed or removed again, so the action is
 * derived from the working copy then (see {@link mergeRetries}).
 *
 * A file that keeps failing, e.g. because its contents are invalid, is given
 * up after {@link MAX_ATTEMPTS} jobs, with a log line; it comes back when a
 * commit touches it, which is how a fix to such a file arrives.
 */

import type { Action } from "./sparql.ts";

/** Jobs a file is retried in before it is given up. */
export const MAX_ATTEMPTS = 10;

/** File name → how many jobs it has failed in so far. */
export type RetryState = Record<string, number>;

export function loadRetries(path: string): RetryState {
  try {
    return JSON.parse(Deno.readTextFileSync(path));
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return {};
    throw error;
  }
}

export function saveRetries(path: string, state: RetryState) {
  const tmp = `${path}.tmp`;
  Deno.writeTextFileSync(tmp, JSON.stringify(state, undefined, 2));
  Deno.renameSync(tmp, path);
}

export interface Change {
  fileName: string;
  action: Action;
}

/**
 * Adds the pending retries to a job's changes. A file the job touches itself
 * keeps the job's action; any other is `modified` if it is in the working copy
 * now and `removed` if not. Both actions replace whatever the store holds, so
 * neither depends on what the failed attempt did or did not get done.
 */
export function mergeRetries(
  changes: Change[],
  state: RetryState,
  exists: (fileName: string) => boolean,
): { changes: Change[]; retried: Change[] } {
  const own = new Set(changes.map((c) => c.fileName));
  const retried = Object.keys(state)
    .filter((f) => !own.has(f))
    .sort()
    .map((fileName) => ({
      fileName,
      action: exists(fileName) ? "modified" as const : "removed" as const,
    }));
  return { changes: [...changes, ...retried], retried };
}

/**
 * The state after a job: files that failed are counted up, and dropped once
 * they reach {@link MAX_ATTEMPTS}; files that succeeded are dropped.
 */
export function nextRetries(
  state: RetryState,
  attempted: string[],
  failed: string[],
): { state: RetryState; givenUp: string[] } {
  const failedSet = new Set(failed);
  const next: RetryState = {};
  const givenUp: string[] = [];
  // pending files this job did not attempt stay as they are
  const attemptedSet = new Set(attempted);
  for (const [f, n] of Object.entries(state)) {
    if (!attemptedSet.has(f)) next[f] = n;
  }
  for (const f of attempted) {
    if (!failedSet.has(f)) continue;
    const n = (state[f] ?? 0) + 1;
    if (n >= MAX_ATTEMPTS) givenUp.push(f);
    else next[f] = n;
  }
  return { state: next, givenUp };
}
