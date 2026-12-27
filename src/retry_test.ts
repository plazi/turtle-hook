import { assertEquals } from "./test_deps.ts";
import {
  loadRetries,
  MAX_ATTEMPTS,
  mergeRetries,
  nextRetries,
  saveRetries,
} from "./retry.ts";

Deno.test("pending files join the job with the action the working copy implies", () => {
  const { changes, retried } = mergeRetries(
    [{ fileName: "data/a.ttl", action: "added" }],
    { "data/b.ttl": 1, "data/c.ttl": 2 },
    (f) => f !== "data/c.ttl",
  );
  assertEquals(retried, [
    { fileName: "data/b.ttl", action: "modified" },
    { fileName: "data/c.ttl", action: "removed" },
  ]);
  assertEquals(changes.length, 3);
});

Deno.test("a file the job touches itself keeps the job's action", () => {
  const { changes, retried } = mergeRetries(
    [{ fileName: "data/b.ttl", action: "removed" }],
    { "data/b.ttl": 3 },
    () => true,
  );
  assertEquals(retried, []);
  assertEquals(changes, [{ fileName: "data/b.ttl", action: "removed" }]);
});

Deno.test("failures are counted, successes dropped, others kept", () => {
  const { state, givenUp } = nextRetries(
    { "data/old.ttl": 2, "data/fixed.ttl": 4, "data/untouched.ttl": 1 },
    ["data/old.ttl", "data/fixed.ttl", "data/new.ttl", "data/fine.ttl"],
    ["data/old.ttl", "data/new.ttl"],
  );
  assertEquals(state, {
    "data/old.ttl": 3,
    "data/new.ttl": 1,
    "data/untouched.ttl": 1,
  });
  assertEquals(givenUp, []);
});

Deno.test("a file is given up after MAX_ATTEMPTS jobs", () => {
  const { state, givenUp } = nextRetries(
    { "data/broken.ttl": MAX_ATTEMPTS - 1 },
    ["data/broken.ttl"],
    ["data/broken.ttl"],
  );
  assertEquals(state, {});
  assertEquals(givenUp, ["data/broken.ttl"]);
});

Deno.test("the state survives a round trip, and a missing file is empty", () => {
  const dir = Deno.makeTempDirSync();
  const path = `${dir}/retry.json`;
  assertEquals(loadRetries(path), {});
  saveRetries(path, { "data/a.ttl": 2 });
  assertEquals(loadRetries(path), { "data/a.ttl": 2 });
  Deno.removeSync(dir, { recursive: true });
});
