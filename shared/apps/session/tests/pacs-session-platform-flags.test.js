const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const code = fs.readFileSync("src/platform-flags.js", "utf8");

function hasAndroidClass(userAgent, coarsePointer) {
  const classes = new Set();
  const sandbox = {
    navigator: { userAgent },
    document: {
      documentElement: {
        classList: {
          add: (c) => classes.add(c),
          contains: (c) => classes.has(c),
        },
      },
    },
    matchMedia: (query) => ({
      matches: query === "(pointer: coarse)" ? coarsePointer : false,
    }),
  };
  sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox);
  return classes.has("is-android");
}

test("platform-flags: Android UA gets is-android", () => {
  const ua = "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36";
  assert.equal(hasAndroidClass(ua, true), true);
});

test("platform-flags: coarse pointer gets is-android even without Android in UA (Quetta)", () => {
  const ua = "Mozilla/5.0 (Linux; U; en-US) AppleWebKit/534.30 Chrome/120 Safari/534.30";
  assert.equal(hasAndroidClass(ua, true), true);
});

test("platform-flags: desktop UA with fine pointer does not get is-android", () => {
  const ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36";
  assert.equal(hasAndroidClass(ua, false), false);
});
