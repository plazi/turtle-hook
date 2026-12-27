import { GHActWorker, type Job } from "./deps.ts";
import { ghActConfig, sparqlConfig, sparqlQueryUri } from "../config/config.ts";
import {
  sharedReferencesQuery,
  statementsFor,
  sweepCandidates,
} from "./sparql.ts";
import { postQuery, postUpdate } from "./endpoint.ts";
import { turtleFileUri } from "./serve_turtle.ts";
import {
  loadRetries,
  MAX_ATTEMPTS,
  mergeRetries,
  nextRetries,
  saveRetries,
} from "./retry.ts";

/** Files that failed in earlier jobs, see retry.ts. In the work dir, which is
 * a volume, so that the list survives a restart or a new image. */
const RETRY_FILE = `${ghActConfig.workDir}/retry.json`;

// temporary, see serve_turtle.ts (https://github.com/ad-freiburg/qlever/issues/2794)
const fileUri = (fileName: string) =>
  `<${turtleFileUri(`http://${Deno.env.get("HOSTNAME")}:4505`, fileName)}>`;

/** Treatments per query when recording what the replaced versions refer to. */
const CAPTURE_BATCH = 200;

const readFile = (fileName: string) =>
  Deno.readTextFileSync(`${_worker.gitRepository!.directory}/${fileName}`);

const _worker = new GHActWorker(
  self,
  async (job: Job, log): Promise<string> => {
    log(
      "Starting transformation\n" + JSON.stringify(job, undefined, 2),
    );

    let added: string[] = [];
    let modified: string[] = [];
    let removed: string[] = [];

    if ("files" in job) {
      modified = job.files.modified ?? [];
      if ("added" in job.files) added = job.files.added;
      if ("removed" in job.files) removed = job.files.removed;
    } else if (job.from) {
      const files = await _worker.gitRepository!.getModifiedAfter(
        job.from,
        job.till,
        log,
      );
      added = files.added;
      modified = files.modified;
      removed = files.removed;
      job.from = files.from;
      job.till = files.till;
    } else {
      throw new Error(
        "Could not start job, neither explicit file list nor from-commit specified",
      );
    }

    added = added.filter((f) => f.endsWith(".ttl"));
    removed = removed.filter((f) => f.endsWith(".ttl"));
    modified = modified.filter((f) => f.endsWith(".ttl"));

    log(`> got added    ${added}`);
    log(`> got removed  ${removed}`);
    log(`> got modified ${modified}`);
    log(`- target is ${sparqlConfig.mode} on ${sparqlConfig.uploadUri}`);

    const retryState = loadRetries(RETRY_FILE);
    const { changes, retried } = mergeRetries(
      [
        ...added.map((f) => ({ fileName: f, action: "added" as const })),
        ...removed.map((f) => ({ fileName: f, action: "removed" as const })),
        ...modified.map((f) => ({ fileName: f, action: "modified" as const })),
      ],
      retryState,
      (f) => {
        try {
          return Deno.statSync(`${_worker.gitRepository!.directory}/${f}`)
            .isFile;
        } catch {
          return false;
        }
      },
    );
    if (retried.length > 0) {
      log(
        `> retrying files that failed before:\n ${
          retried.map((c) => `${c.action} ${c.fileName}`).join("\n ")
        }`,
      );
      // a retried removal or modification needs its references recorded too
      for (const c of retried) {
        if (c.action === "removed") removed.push(c.fileName);
        else modified.push(c.fileName);
      }
    }

    log(`- file count: ${changes.length}`);

    const failingFiles: string[] = [];
    let succeededOnce = false;
    // single-graph mode only: the taxon names and concepts the replaced
    // versions referred to, collected after the job if nothing refers to them
    // any more (see sweepCandidates)
    const sweepCandidateSet = new Set<string>();
    let captureFailures = 0;

    if (sparqlConfig.mode === "single-graph") {
      // Read before any update removes the old versions' links. Added files
      // are skipped: they have no stored version, except when a commit range
      // is replayed, and then the full sweep (src/sweep.ts) is the remedy.
      const replaced = [...removed, ...modified];
      for (let i = 0; i < replaced.length; i += CAPTURE_BATCH) {
        const batch = replaced.slice(i, i + CAPTURE_BATCH);
        try {
          const rows = await postQuery(
            sparqlQueryUri,
            sharedReferencesQuery(sparqlConfig, batch),
          );
          for (const row of rows) sweepCandidateSet.add(row.shared.value);
        } catch (error) {
          // not a reason to hold back the data itself: these files are still
          // updated, only what they orphan is left for the full sweep
          captureFailures += batch.length;
          log(
            ` » could not record what ${batch.length} files refer to: ${error}`,
          );
        }
      }
    }

    for (const { fileName, action } of changes) {
      try {
        // built per file rather than up front so that a file we cannot even
        // turn into an update is reported like any other failing file
        const statements = statementsFor(sparqlConfig, fileName, action, {
          fileUri,
          readFile,
        });
        for (const statement of statements) {
          log(`» handling ${fileName}\n  ${statement}`);
          await postUpdate(sparqlConfig.uploadUri, statement);
        }
        succeededOnce = true;
        log("» success");
      } catch (error) {
        failingFiles.push(fileName);
        log(" » error:");
        log("" + error);
      }
    }

    // the data itself is in by now; leftovers are inert and src/sweep.ts can
    // still collect them, so an incomplete sweep is reported, not thrown
    let sweepFailure = captureFailures > 0
      ? `sweep incomplete: could not record the references of ${captureFailures} files`
      : "";
    if (sparqlConfig.mode === "single-graph" && sweepCandidateSet.size > 0) {
      log(`- sweeping ${sweepCandidateSet.size} candidates`);
      const { removed: removedCount, failed } = await sweepCandidates(
        sparqlConfig,
        sweepCandidateSet,
        {
          select: (query) => postQuery(sparqlQueryUri, query),
          update: (statement) => postUpdate(sparqlConfig.uploadUri, statement),
        },
        { log },
      );
      log(`» swept ${removedCount} orphaned resources`);
      if (failed.length > 0) {
        log(`» not examined, left for src/sweep.ts:\n ${failed.join("\n ")}`);
        sweepFailure = [
          sweepFailure,
          `sweep incomplete: ${failed.length} candidates not examined`,
        ].filter(Boolean).join("; ");
      }
    }

    const { state: nextState, givenUp } = nextRetries(
      retryState,
      changes.map((c) => c.fileName),
      failingFiles,
    );
    saveRetries(RETRY_FILE, nextState);
    if (Object.keys(nextState).length > 0) {
      log(
        `- ${
          Object.keys(nextState).length
        } files will be retried with the next job`,
      );
    }
    if (givenUp.length > 0) {
      log(
        `- giving up after ${MAX_ATTEMPTS} jobs, until a commit touches them:\n ${
          givenUp.join("\n ")
        }`,
      );
    }

    log("< done");
    if (changes.length > 0 && !succeededOnce) {
      log(`All failed:\n ${failingFiles.join("\n ")}`);
      throw new Error(`All failed`);
    } else if (failingFiles.length > 0) {
      log(`Some failed:\n ${failingFiles.join("\n ")}`);
      return `Some failed: ${failingFiles.length} of ${changes.length} failed` +
        (sweepFailure ? `; ${sweepFailure}` : "");
    } else if (sweepFailure) {
      log(`All files succeeded, but: ${sweepFailure}`);
      return `All files succeeded, but: ${sweepFailure}`;
    } else {
      log("All succeeded");
      return "";
    }
  },
);
