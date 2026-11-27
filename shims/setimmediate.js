// Replaces the "setimmediate" polyfill that JSZip loads. The original falls back to
// <script> elements and `new Function` for very old browsers, which Obsidian's plugin
// review flags. Obsidian (Electron, iOS/Android WebViews) only needs a timer fallback.
if (typeof globalThis.setImmediate !== "function") {
  globalThis.setImmediate = function (callback, ...args) {
    return setTimeout(function () {
      callback(...args);
    }, 0);
  };
}
