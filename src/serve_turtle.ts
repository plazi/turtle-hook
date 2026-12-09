/**
 * Serves the working copy's turtle files to the endpoint, for `LOAD`.
 *
 * TEMPORARY WORKAROUND for a QLever bug, to be removed once QLever accepts
 * the charset parameter:
 * https://github.com/ad-freiburg/qlever/issues/2794
 *
 * GHAct already serves the work dir, through Deno's `serveDir`, but that sends
 * `Content-Type: text/turtle; charset=UTF-8`. The parameter is valid (the
 * Turtle media type allows `charset`, and only UTF-8), yet QLever's `LOAD`
 * rejects any media type with parameters. Plain `text/turtle` means the same
 * thing and every endpoint takes it.
 *
 * GHAct reserves the paths under the work dir, so this lives on a path of its
 * own and takes the file as a query parameter. Once QLever is fixed, drop this
 * module and point `fileUri` in worker.ts back at
 * `/workdir/repository/<file>`.
 */

export const TURTLE_PATH = "/turtle";

/** Uri the endpoint fetches `fileName` (relative to the repository) from. */
export function turtleFileUri(origin: string, fileName: string) {
  return `${origin}${TURTLE_PATH}?file=${encodeURIComponent(fileName)}`;
}

/**
 * Any relative path to a `.ttl` file the worker may queue (spaces and
 * non-ASCII names included), but nothing that climbs out: no absolute path,
 * no `..` or empty segment, no backslash or NUL. Symlinks are caught by the
 * handler's realPath check.
 */
export function isServableFile(fileName: string) {
  return fileName.endsWith(".ttl") &&
    !fileName.startsWith("/") &&
    !/[\\\0]/.test(fileName) &&
    !fileName.split("/").some((segment) => segment === ".." || segment === "");
}

export function turtleFileHandler(repositoryDir: string) {
  return async (request: Request): Promise<Response> => {
    const fileName = new URL(request.url).searchParams.get("file") ?? "";
    if (!isServableFile(fileName)) {
      return new Response("Bad request", { status: 400 });
    }
    try {
      // The lexical check above does not stop a committed symlink (to a file
      // or a directory) from pointing outside the checkout, so resolve both
      // and read only what really lies inside the repository.
      const root = await Deno.realPath(repositoryDir);
      const path = await Deno.realPath(`${root}/${fileName}`);
      if (!path.startsWith(`${root}/`)) {
        return new Response("Forbidden", { status: 403 });
      }
      const body = await Deno.readFile(path);
      return new Response(body, { headers: { "Content-Type": "text/turtle" } });
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) {
        return new Response("Not found", { status: 404 });
      }
      throw error;
    }
  };
}
