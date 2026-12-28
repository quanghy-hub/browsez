const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const offscreenSource = [
  "src/shared.js",
  "src/shared/pacs-core/audio.offscreen.js",
]
  .map((path) => fs.readFileSync(path, "utf8"))
  .join("\n");

test("offscreen processor reuses streams and updates the GainNode", async () => {
  const harness = createOffscreenHarness();

  let result = await harness.send("audio.ensure", {
    tabId: 7,
    streamId: "stream-7",
    volume: 150,
  });
  assert.equal(result.active, true);
  assert.equal(result.reused, false);
  assert.equal(harness.mediaRequests, 1);
  assert.equal(harness.gains[0].gain.value, 1.5);
  assert.equal(harness.ramps[0].timeConstant, 0.015);

  result = await harness.send("audio.ensure", {
    tabId: 7,
    streamId: "unused",
    volume: 60,
  });
  assert.equal(result.reused, true);
  assert.equal(harness.mediaRequests, 1);
  assert.equal(harness.gains[0].gain.value, 0.6);

  await harness.send("audio.set", { tabId: 7, volume: 400 });
  assert.equal(harness.gains[0].gain.value, 4);

  result = await harness.send("audio.stop", { tabId: 7 });
  assert.equal(result.stopped, true);
  assert.equal(harness.trackStopped, true);
  assert.equal(harness.contextClosed, true);
});

test("the offscreen document schedules its own close after the last processor stops", async () => {
  const harness = createOffscreenHarness();

  await harness.send("audio.ensure", { tabId: 3, streamId: "s3", volume: 150 });
  await harness.send("audio.stop", { tabId: 3 });
  const armed = harness.pendingIdleCallback;
  assert.notEqual(armed, null);

  // Re-creating a processor before the timer fires cancels that close.
  await harness.send("audio.ensure", { tabId: 4, streamId: "s4", volume: 150 });
  harness.fireIdleCallback();
  assert.equal(harness.offscreenCloses, 0);

  await harness.send("audio.stop", { tabId: 4 });
  assert.notEqual(harness.pendingIdleCallback, null);
  harness.fireIdleCallback();
  assert.equal(harness.offscreenCloses, 1);
});

function createOffscreenHarness() {
  let listener;
  let mediaRequests = 0;
  let trackStopped = false;
  let contextClosed = false;
  let offscreenCloses = 0;
  let pendingIdleCallback = null;
  const gains = [];
  const ramps = [];
  const track = {
    addEventListener() {},
    stop() {
      trackStopped = true;
    },
  };
  const stream = { getTracks: () => [track] };
  const source = { connect: (node) => node, disconnect() {} };

  class AudioContextMock {
    constructor() {
      this.destination = {};
      this.currentTime = 1;
    }
    createMediaStreamSource() {
      return source;
    }
    createGain() {
      const gain = {
        gain: {
          value: 1,
          cancelScheduledValues() {},
          setTargetAtTime(value, startTime, timeConstant) {
            this.value = value;
            ramps.push({ value, startTime, timeConstant });
          },
        },
        connect: () => gain,
        disconnect() {},
      };
      gains.push(gain);
      return gain;
    }
    async resume() {}
    async close() {
      contextClosed = true;
    }
  }
  const context = vm.createContext({
    AudioContext: AudioContextMock,
    navigator: {
      mediaDevices: {
        async getUserMedia() {
          mediaRequests += 1;
          return stream;
        },
      },
    },
    chrome: {
      offscreen: {
        async closeDocument() {
          offscreenCloses += 1;
        },
      },
      runtime: {
        id: "ext-id-123",
        onMessage: {
          addListener(value) {
            listener = value;
          },
        },
      },
    },
    Map,
    setTimeout(callback) {
      pendingIdleCallback = callback;
      return 1;
    },
    clearTimeout() {
      pendingIdleCallback = null;
    },
  });
  vm.runInContext(offscreenSource, context);

  return {
    gains,
    ramps,
    get mediaRequests() {
      return mediaRequests;
    },
    get trackStopped() {
      return trackStopped;
    },
    get contextClosed() {
      return contextClosed;
    },
    get offscreenCloses() {
      return offscreenCloses;
    },
    get pendingIdleCallback() {
      return pendingIdleCallback;
    },
    fireIdleCallback() {
      const callback = pendingIdleCallback;
      pendingIdleCallback = null;
      callback?.();
    },
    send(type, payload, sender = { id: "ext-id-123" }) {
      return new Promise((resolve, reject) => {
        listener(
          { target: "audio-offscreen", type, ...payload },
          sender,
          (response) => {
            response.ok
              ? resolve(response.data)
              : reject(new Error(response.error));
          },
        );
      });
    },
  };
}
