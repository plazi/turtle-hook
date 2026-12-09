import { GHActServer } from "./deps.ts";
import { colConfig, ghActConfig } from "../config/config.ts";
import { scheduleColUpdates } from "./col_update.ts";
import { TURTLE_PATH, turtleFileHandler } from "./serve_turtle.ts";

const worker = new Worker(import.meta.resolve("./worker.ts"), {
  type: "module",
});
const server = new GHActServer(worker, ghActConfig);
// endpoints fetch the files for `LOAD` from here; a temporary workaround for
// https://github.com/ad-freiburg/qlever/issues/2794, see serve_turtle.ts
server.addHandler(
  TURTLE_PATH,
  "GET",
  turtleFileHandler(`${ghActConfig.workDir}/repository`),
);
if (colConfig.enabled) scheduleColUpdates();
await server.serve(); // defaults to port 4505
