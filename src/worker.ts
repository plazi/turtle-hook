import { GHActWorker, type Job } from "./deps.ts";
import { sparqlConfig, sparqlQueryUri } from "../config/config.ts";
import {
  type Action,
  sharedReferencesQuery,
  statementsFor,
  sweepCandidates,
} from "./sparql.ts";
import { postQuery, postUpdate } from "./endpoint.ts";
import { turtleFileUri } from "./serve_turtle.ts";

// temporary, see serve_turtle.ts (https://github.com/ad-freiburg/qlever/issues/2794)
const fileUri = (fileName: string) =>
  `<${turtleFileUri(`http://${Deno.env.get("HOSTNAME")}:4505`, fileName)}>`;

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

    const changes: { fileName: string; action: Action }[] = [
      ...added.map((f) => ({ fileName: f, action: "added" as const })),
      ...removed.map((f) => ({ fileName: f, action: "removed" as const })),
      ...modified.map((f) => ({ fileName: f, action: "modified" as const })),
    ];

    log(`- file count: ${changes.length}`);

    const failingFiles: string[] = [];
    let succeededOnce = false;
    // single-graph mode only: the taxon names and concepts the replaced
    // versions referred to, collected after the job if nothing refers to them
    // any more (see sweepCandidates)
    const sweepCandidateSet = new Set<string>();

    for (const { fileName, action } of changes) {
      try {
        if (sparqlConfig.mode === "single-graph") {
          // must be read before the update removes the old version's links
          const rows = await postQuery(
            sparqlQueryUri,
            sharedReferencesQuery(sparqlConfig, fileName),
          );
          for (const row of rows) sweepCandidateSet.add(row.shared.value);
        }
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

    let sweepFailure = "";
    if (sparqlConfig.mode === "single-graph" && sweepCandidateSet.size > 0) {
      log(`- sweeping ${sweepCandidateSet.size} candidates`);
      try {
        const removedCount = await sweepCandidates(
          sparqlConfig,
          sweepCandidateSet,
          {
            select: (query) => postQuery(sparqlQueryUri, query),
            update: (statement) =>
              postUpdate(sparqlConfig.uploadUri, statement),
          },
        );
        log(`» swept ${removedCount} orphaned resources`);
      } catch (error) {
        // the data itself is in; leftovers are inert and src/sweep.ts can
        // still collect them, so this does not fail the job
        sweepFailure = `sweep failed: ${error}`;
        log(` » ${sweepFailure}`);
      }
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
      log(`All files succeeded, but the ${sweepFailure}`);
      return `All files succeeded, but the ${sweepFailure}`;
    } else {
      log("All succeeded");
      return "";
    }
  },
);
