// Sync tests run against the Worker that is deployed: shared/worker in the
// repo. They run from shared/apps/session and from dist/<platform>/session,
// so the repo root is found by walking up.
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

function sharedWorkerUrl() {
  let dir = __dirname;
  while (dir !== path.dirname(dir)) {
    const candidate = path.join(dir, "shared", "worker", "src", "index.js");
    if (fs.existsSync(candidate)) {
      return pathToFileURL(candidate).href;
    }
    dir = path.dirname(dir);
  }
  throw new Error(`shared/worker/src/index.js not found above ${__dirname}`);
}

module.exports = { sharedWorkerUrl };
