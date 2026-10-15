/**
 * macOS Trackpad & Fluid Gesture Recognizer
 * Distinguishes Apple Magic Trackpad / Magic Mouse events from discrete mouse wheels.
 */

/**
 * Checks if a WheelEvent originated from a macOS trackpad or Magic Mouse.
 * Characteristic: deltaMode = 0 (pixels), fractional deltas, or horizontal deltaX present.
 *
 * @param {WheelEvent} event
 * @returns {boolean}
 */
export function isMacTrackpadWheel(event) {
  if (!event) return false;
  // deltaMode 0 is DOM_DELTA_PIXEL (typical for touchpads and smooth wheels)
  if (event.deltaMode !== 0) return false;

  // Having non-zero deltaX while scrolling vertically is a strong indicator of multi-axis trackpad
  if (Math.abs(event.deltaX) > 0) return true;

  // Discrete wheel clicks typically jump by multiples of 50 or 100
  // Trackpad events produce smaller fractional increments
  const isFractional = !Number.isInteger(event.deltaY) || Math.abs(event.deltaY) < 15;
  return isFractional;
}

/**
 * Filter for macOS Trackpad Momentum / Inertia Scrolling.
 * When the user lifts fingers, macOS continues sending decaying wheel events.
 * This class filters out those decaying events when listening for discrete triggers.
 */
export class InertiaFilter {
  constructor(timeoutMs = 120) {
    this.timeoutMs = timeoutMs;
    this.lastTime = 0;
    this.lastDeltaY = 0;
    this.isDecaying = false;
  }

  /**
   * Evaluates a wheel event. Returns true if the event is from active finger touch.
   * Returns false if the event is decaying momentum.
   *
   * @param {WheelEvent} event
   * @returns {boolean}
   */
  filter(event) {
    const now = Date.now();
    const dt = now - this.lastTime;
    const currentDelta = Math.abs(event.deltaY);

    this.lastTime = now;

    if (dt > this.timeoutMs) {
      // New gesture stroke started
      this.isDecaying = false;
      this.lastDeltaY = currentDelta;
      return true;
    }

    if (this.isDecaying) {
      // Still in decay phase
      this.lastDeltaY = currentDelta;
      return false;
    }

    // If delta is strictly decreasing over consecutive rapid events, mark as decaying
    if (currentDelta < this.lastDeltaY * 0.8 && dt < 40) {
      this.isDecaying = true;
      this.lastDeltaY = currentDelta;
      return false;
    }

    this.lastDeltaY = currentDelta;
    return true;
  }

  reset() {
    this.lastTime = 0;
    this.lastDeltaY = 0;
    this.isDecaying = false;
  }
}

/**
 * Detects pinch-to-zoom gestures on macOS Trackpad.
 * In Chromium on macOS, trackpad pinch fires a 'wheel' event with event.ctrlKey === true.
 *
 * @param {WheelEvent} event
 * @returns {number|null} Pinch scale delta, or null if not a pinch event.
 */
export function getTrackpadPinchDelta(event) {
  if (!event || !event.ctrlKey) return null;
  // Negative deltaY means zooming in (spreading fingers)
  // Positive deltaY means zooming out (pinching fingers)
  return -event.deltaY * 0.01;
}
