const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const contentSource = fs.readFileSync("src/shared/pacs-core/content.audio.js", "utf8");

test("saved domain volume applies to existing and newly added media", async () => {
  const firstMedia = createMediaElement();
  const harness = createContentHarness([firstMedia], 10);
  await harness.initialized();

  assert.equal(firstMedia.volume, 0.1);

  firstMedia.volume = 0.8;
  assert.equal(firstMedia.volume, 0.1);

  const nextMedia = createMediaElement();
  harness.addNode(nextMedia);
  assert.equal(nextMedia.volume, 0.1);

  harness.apply({ contentVolume: 0 });
  assert.equal(firstMedia.volume, 0);
  assert.equal(nextMedia.volume, 0);
});

function createMediaElement() {
  const listeners = new Map();
  let volume = 1;
  return {
    matches: (selector) => selector === "audio, video",
    querySelectorAll: () => [],
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    get volume() {
      return volume;
    },
    set volume(value) {
      volume = value;
      listeners.get("volumechange")?.();
    },
  };
}

function createContentHarness(mediaElements, initialVolume) {
  let messageListener;
  let observerCallback;
  const document = {
    matches: () => false,
    querySelectorAll: () => mediaElements,
  };
  class MutationObserverMock {
    constructor(callback) {
      observerCallback = callback;
    }
    observe() {}
  }
  const context = vm.createContext({
    window: {},
    document,
    MutationObserver: MutationObserverMock,
    WeakSet,
    chrome: {
      runtime: {
        onMessage: {
          addListener(listener) {
            messageListener = listener;
          },
        },
        sendMessage: async () => ({
          ok: true,
          data: { contentVolume: initialVolume },
        }),
      },
    },
  });
  vm.runInContext(contentSource, context);

  return {
    initialized: () => new Promise((resolve) => setImmediate(resolve)),
    addNode(node) {
      mediaElements.push(node);
      observerCallback([{ addedNodes: [node] }]);
    },
    apply(state) {
      messageListener({ target: "audio-content", type: "audio.apply", state });
    },
  };
}
