const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

// Firefox shares cloud profiles with the Chromium builds, which save session
// data into them. Normalizing local state must not drop that data, or a push
// from Firefox would wipe the sessions and cookies stored in the cloud.
test("Firefox normalization keeps session data and unknown site fields", () => {
  const context = vm.createContext({ chrome: {}, crypto });
  vm.runInContext(fs.readFileSync("src/background.state.js", "utf8"), context);

  const session = {
    name: "Admin",
    cookies: [{ name: "sid", value: "keep-me", domain: "app.example" }],
    localStorage: { token: "t" },
    sessionStorage: {},
  };
  const input = {
    sites: [
      {
        id: "site-1",
        origin: "https://app.example",
        host: "app.example",
        pacsViewerTabsEnabled: true,
        activeSlot: 0,
        sessions: [session],
        futureField: { keep: true },
      },
    ],
  };

  const normalized = JSON.parse(
    vm.runInContext(
      `JSON.stringify(normalizeState(${JSON.stringify(input)}))`,
      context,
    ),
  );
  const [site] = normalized.sites;
  assert.deepEqual(site.sessions, [session]);
  assert.equal(site.activeSlot, 0);
  assert.deepEqual(site.futureField, { keep: true });
  assert.equal(site.pacsViewerTabsEnabled, true);
  assert.equal(site.id, "site-1");
});
