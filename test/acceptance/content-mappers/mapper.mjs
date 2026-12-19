// TypeScript 7.1 content mapper protocol. The launch record precedes even the initialize request.
import { appendFileSync } from "node:fs";

const [log, name] = process.argv.slice(2);
const record = event => appendFileSync(log, JSON.stringify({ name, ...event }) + "\n");
record({ method: "launch" });
const projects = new Map();

function handle(method, params) {
  switch (method) {
    case "initialize":
      return { positionEncoding: "utf-16", diagnosticSource: "fixture" };
    case "openProject":
      projects.set(params.projectHandle, params.options);
      return {};
    case "closeProject":
      projects.delete(params.projectHandle);
      return null;
    case "transform": {
      const options = projects.get(params.projectHandle);
      record({ method, file: params.fileName, options });
      if (options?.crash) process.exit(23);
      const text = params.content;
      // Exact input keys let two snapshots of the same path receive different projections.
      if (options?.outputs && Object.hasOwn(options.outputs, "input:" + text)) return options.outputs["input:" + text];
      return { text, extension: ".ts", mappings: [[0, text.length, 0, text.length, 0]] };
    }
    default:
      throw new Error("Unexpected request " + method);
  }
}

let input = Buffer.alloc(0);
for await (const chunk of process.stdin) {
  input = Buffer.concat([input, chunk]);
  while (input.length) {
    const boundary = input.indexOf("\r\n\r\n");
    if (boundary < 0) break;
    const length = /^Content-Length:\s*(\d+)$/im.exec(input.toString("ascii", 0, boundary));
    if (!length) throw new Error("Missing Content-Length");
    const start = boundary + 4;
    const end = start + Number(length[1]);
    if (end > input.length) break;
    const { method, params, id } = JSON.parse(input.toString("utf8", start, end));
    input = input.subarray(end);
    const response = JSON.stringify({ jsonrpc: "2.0", id, result: handle(method, params) });
    process.stdout.write("Content-Length: " + Buffer.byteLength(response) + "\r\n\r\n" + response);
  }
}
