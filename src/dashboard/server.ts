import { once } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, relative, sep } from "node:path";
import { Worker } from "node:worker_threads";
import type { ReportRequest } from "./reports.ts";
import type { ProjectRequest } from "../project/project-input.ts";

const contentTypes = new Map([
  [".html", "text/html; charset=utf-8"], [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"], [".woff2", "font/woff2"],
  [".woff", "font/woff"], [".ico", "image/x-icon"], [".svg", "image/svg+xml"],
]);

function dashboardAssets(directory: string) {
  const assets = new Map<string, string>();
  if (!existsSync(join(directory, "index.html"))) {
    throw new Error("Missing visualiser build. Run npm run build in the Metalmark checkout.");
  }
  // Only serve known build outputs. Never turn request paths into filesystem paths.
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !contentTypes.has(extname(entry.name))) continue;
    const file = join(entry.parentPath, entry.name);
    const path = relative(directory, file).split(sep).join("/");
    if (path === "index.html") assets.set("/", file);
    else if (path === "favicon.ico" || path.startsWith("_next/static/")) assets.set("/" + path, file);
  }
  return assets;
}

function analyse(request: ReportRequest) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const entry = new URL("./report-worker" + extname(import.meta.filename), import.meta.url);
    const worker = new Worker(entry, { workerData: request });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", code => reject(new Error(`Analysis worker exited without a report (code ${code}).`)));
  });
}

export async function serveDashboard(directory: string, project: ProjectRequest | undefined, port: number) {
  const assets = dashboardAssets(directory);
  // Share simultaneous requests, but always analyse again after a completed report.
  const pending = new Map<ReportRequest["resource"], Promise<Uint8Array>>();
  function report(resource: ReportRequest["resource"], config: ProjectRequest) {
    let result = pending.get(resource);
    if (!result) {
      result = analyse({ project: config, resource }).finally(() => pending.delete(resource));
      pending.set(resource, result);
    }
    return result;
  }

  async function respond(request: IncomingMessage, response: ServerResponse) {
    const host = `127.0.0.1:${request.socket.localPort}`;
    const { headers, url = "" } = request;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
    if (headers.host !== host || (headers.origin !== undefined && headers.origin !== "http://" + host)) {
      return response.writeHead(403).end();
    }
    if (request.method !== "GET") return response.writeHead(405, { Allow: "GET" }).end();

    if (url === "/api/project" || url === "/api/comparison") {
      const site = headers["sec-fetch-site"];
      if (site && site !== "same-origin" && site !== "none") return response.writeHead(403).end();
      if (!project && url === "/api/comparison") return response.writeHead(404).end();
      const data = project ? await report(url, project) : '{"sample":true}';
      return response.writeHead(200, { "Content-Type": "application/json" }).end(data);
    }

    const file = assets.get(url.split("?", 1)[0]);
    if (!file) return response.writeHead(404).end();
    const data = await readFile(file);
    return response.writeHead(200, { "Content-Type": contentTypes.get(extname(file)) }).end(data);
  }

  const server = createServer((request, response) => {
    respond(request, response).catch(error => {
      console.error(error instanceof Error ? error.message : error);
      response.writeHead(500).end();
    });
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address && typeof address !== "string") console.log(`Metalmark: http://127.0.0.1:${address.port}`);
  return server;
}
