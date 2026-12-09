import { assertEquals } from "./test_deps.ts";
import {
  isServableFile,
  turtleFileHandler,
  turtleFileUri,
} from "./serve_turtle.ts";

Deno.test("turtleFileUri puts the file into the query", () => {
  assertEquals(
    turtleFileUri("http://host:4505", "data/03/83/87/ABC.ttl"),
    "http://host:4505/turtle?file=data%2F03%2F83%2F87%2FABC.ttl",
  );
});

Deno.test("isServableFile refuses anything outside the repository", () => {
  assertEquals(isServableFile("data/03/83/87/ABC.ttl"), true);
  assertEquals(isServableFile("../etc/passwd.ttl"), false);
  assertEquals(isServableFile("data/../../x.ttl"), false);
  assertEquals(isServableFile("/etc/x.ttl"), false);
  assertEquals(isServableFile("data/03/ABC.nt"), false);
  assertEquals(isServableFile(""), false);
});

Deno.test("turtleFileHandler serves plain text/turtle", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.mkdir(`${dir}/data`);
    await Deno.writeTextFile(`${dir}/data/A.ttl`, "<a:s> <a:p> <a:o> .\n");
    const handler = turtleFileHandler(dir);
    const ok = await handler(
      new Request(turtleFileUri("http://h", "data/A.ttl")),
    );
    assertEquals(ok.status, 200);
    assertEquals(ok.headers.get("Content-Type"), "text/turtle");
    assertEquals(await ok.text(), "<a:s> <a:p> <a:o> .\n");
    const missing = await handler(
      new Request(turtleFileUri("http://h", "data/B.ttl")),
    );
    assertEquals(missing.status, 404);
    await missing.body?.cancel();
    const bad = await handler(new Request("http://h/turtle?file=../A.ttl"));
    assertEquals(bad.status, 400);
    await bad.body?.cancel();
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
