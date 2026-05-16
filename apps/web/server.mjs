import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("./src", import.meta.url));
const host = process.env.WEB_HOST ?? "127.0.0.1";
const port = Number(process.env.WEB_PORT ?? 5173);

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    const pathname = url.pathname === "/" ? "/index.html" : url.pathname;
    const requested = normalize(join(root, pathname));

    if (!requested.startsWith(root) || !existsSync(requested)) {
      write(response, 404, "Not found", "text/plain; charset=utf-8");
      return;
    }

    const fileStat = await stat(requested);
    if (!fileStat.isFile()) {
      write(response, 404, "Not found", "text/plain; charset=utf-8");
      return;
    }

    response.writeHead(200, {
      "content-type": mimeTypes[extname(requested)] ?? "application/octet-stream"
    });
    createReadStream(requested).pipe(response);
  } catch (error) {
    write(response, 500, error.message, "text/plain; charset=utf-8");
  }
});

server.listen(port, host, () => {
  console.log(`Web app listening on http://${host}:${port}`);
});

function write(response, statusCode, body, contentType) {
  response.writeHead(statusCode, { "content-type": contentType });
  response.end(body);
}
