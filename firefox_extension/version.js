/**
 * Renders manifest version into elements marked data-fg-version / data-fg-version-full.
 */
(function () {
  try {
    const version = chrome.runtime.getManifest().version || "?";
    const shortLabel = "v" + version;
    const longLabel = "FocusGuard " + shortLabel;

    document.querySelectorAll("[data-fg-version]").forEach((el) => {
      el.textContent = shortLabel;
      el.title = "FocusGuard build " + version;
    });
    document.querySelectorAll("[data-fg-version-full]").forEach((el) => {
      el.textContent = longLabel;
      el.title = "FocusGuard build " + version;
    });
  } catch (e) {
    // ignore
  }
})();