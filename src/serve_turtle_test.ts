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

Deno.test("turtleFileHandler refuses symlinks that leave the repository", async () => {
  const outside = await Deno.makeTempDir();
  const dir = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(`${outside}/secret.ttl`, "<s:s> <s:p> <s:o> .\n");
    await Deno.mkdir(`${dir}/data`);
    await Deno.writeTextFile(`${dir}/data/A.ttl`, "<a:s> <a:p> <a:o> .\n");
    await Deno.symlink(`${outside}/secret.ttl`, `${dir}/data/file-link.ttl`);
    await Deno.symlink(outside, `${dir}/data/dir-link`);
    await Deno.symlink(`${dir}/data/A.ttl`, `${dir}/data/inside-link.ttl`);
    const handler = turtleFileHandler(dir);
    for (const file of ["data/file-link.ttl", "data/dir-link/secret.ttl"]) {
      const res = await handler(new Request(turtleFileUri("http://h", file)));
      assertEquals(res.status, 403, file);
      await res.body?.cancel();
    }
    const inside = await handler(
      new Request(turtleFileUri("http://h", "data/inside-link.ttl")),
    );
    assertEquals(inside.status, 200);
    assertEquals(await inside.text(), "<a:s> <a:p> <a:o> .\n");
  } finally {
    await Deno.remove(dir, { recursive: true });
    await Deno.remove(outside, { recursive: true });
  }
});
