/**
 * FocusGuard - Content Script
 * Runs on all pages at document_start.
 *
 * 1. Checks status immediately before rendering to eliminate flash of blocked content.
 * 2. Tracks active engaged time (visibility + focus + user activity heartbeat).
 * 3. Shows warning toasts when limits are approaching.
 * 4. Shows pause status pill when a site is temporarily paused.
 */

(() => {
  // Prevent duplicate execution
  if (window.__focusGuardInjected) return;
  window.__focusGuardInjected = true;

  // Exempt internal or extension pages
  if (window.location.protocol === "safari-web-extension:" ||
      window.location.protocol === "chrome-extension:" ||
      window.location.protocol === "moz-extension:" ||
      window.location.protocol === "about:") {
    return;
  }

  let enforcePollTimer = null;
  let isMonitored = false;
  let isBlocked = false;
  let isPaused = false;
  let heartbeatTimer = null;
  let lastUserActivityTime = Date.now();
  let warnedThresholds = new Set();
  let floatingPillElement = null;

  // After the extension is reloaded/updated, old content scripts lose their runtime.
  // Detect that, stop all timers, and never throw "Extension context invalidated".
  function contextAlive() {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch (e) {
      return false;
    }
  }

  function shutdown() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (enforcePollTimer) clearInterval(enforcePollTimer);
    heartbeatTimer = null;
    enforcePollTimer = null;
  }

  function send(message, callback) {
    if (!contextAlive()) {
      shutdown();
      return;
    }
    try {
      chrome.runtime.sendMessage(message, (response) => {
        // Reading lastError marks it handled (otherwise Chrome logs "Unchecked runtime.lastError").
        const err = chrome.runtime.lastError;
        if (callback) callback(err ? null : response);
      });
    } catch (e) {
      shutdown();
    }
  }

  // --------------------------------------------------------------------------
  // User Activity Tracking (Prevents counting time when away from keyboard)
  // --------------------------------------------------------------------------
  const markActive = () => {
    lastUserActivityTime = Date.now();
  };

  ["mousemove", "keydown", "scroll", "click", "touchstart"].forEach((evt) => {
    window.addEventListener(evt, markActive, { passive: true, capture: true });
  });

  function isUserEngaged() {
    const isVisible = document.visibilityState === "visible";
    const hasFocus = document.hasFocus ? document.hasFocus() : true;
    const isRecent = (Date.now() - lastUserActivityTime) < 45000; // 45 seconds idle timeout
    return isVisible && hasFocus && isRecent;
  }

  // --------------------------------------------------------------------------
  // Floating Toast / Banner (Shadow DOM for isolated styling)
  // --------------------------------------------------------------------------
  let hostContainer = null;
  let shadowRoot = null;

  function ensureShadowContainer() {
    if (hostContainer && shadowRoot) return shadowRoot;
    hostContainer = document.createElement("div");
    hostContainer.id = "focusguard-root-host";
    hostContainer.style.cssText = "all: initial; position: fixed; z-index: 2147483647; top: 16px; right: 16px; pointer-events: none;";
    shadowRoot = hostContainer.attachShadow({ mode: "closed" });

    // Global style for shadow DOM
    const style = document.createElement("style");
    style.textContent = `
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
      .fg-toast {
        pointer-events: auto;
        display: flex;
        align-items: center;
        gap: 10px;
        background: rgba(15, 23, 42, 0.94);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        color: #FFFFFF;
        padding: 10px 16px;
        border-radius: 12px;
        box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.4), 0 0 0 1px rgba(255, 255, 255, 0.15);
        font-size: 13px;
        margin-bottom: 8px;
        transition: all 0.3s cubic-bezier(0.16, 1, 0.3, 1);
        transform: translateY(-10px);
        opacity: 0;
      }
      .fg-toast.fg-visible {
        transform: translateY(0);
        opacity: 1;
      }
      .fg-toast-warning {
        border-left: 4px solid #F59E0B;
      }
      .fg-toast-urgent {
        border-left: 4px solid #EF4444;
      }
      .fg-pill {
        pointer-events: auto;
        display: flex;
        align-items: center;
        gap: 8px;
        background: rgba(16, 185, 129, 0.95);
        color: white;
        padding: 6px 12px;
        border-radius: 20px;
        font-size: 12px;
        font-weight: 600;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
        cursor: pointer;
      }
      .fg-btn {
        background: rgba(255, 255, 255, 0.2);
        border: none;
        color: white;
        padding: 3px 8px;
        border-radius: 6px;
        font-size: 11px;
        cursor: pointer;
        margin-left: 4px;
      }
      .fg-btn:hover {
        background: rgba(255, 255, 255, 0.35);
      }
    `;
    shadowRoot.appendChild(style);

    // Append to body when available
    const mount = () => {
      if (document.body && !document.getElementById("focusguard-root-host")) {
        document.body.appendChild(hostContainer);
      }
    };
    if (document.body) {
      mount();
    } else {
      document.addEventListener("DOMContentLoaded", mount);
    }

    return shadowRoot;
  }

  function showWarningToast(title, message, isUrgent = false) {
    const root = ensureShadowContainer();
    const toast = document.createElement("div");
    toast.className = `fg-toast ${isUrgent ? "fg-toast-urgent" : "fg-toast-warning"}`;
    const icon = document.createElement("div");
    icon.style.fontSize = "18px";
    icon.textContent = isUrgent ? "⏳" : "⚠️";
    const body = document.createElement("div");
    const titleEl = document.createElement("div");
    titleEl.style.fontWeight = "600";
    titleEl.style.fontSize = "13px";
    titleEl.textContent = title || "";
    const messageEl = document.createElement("div");
    messageEl.style.fontSize = "12px";
    messageEl.style.opacity = "0.85";
    messageEl.textContent = message || "";
    body.append(titleEl, messageEl);
    toast.append(icon, body);
    root.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add("fg-visible"));

    setTimeout(() => {
      toast.classList.remove("fg-visible");
      setTimeout(() => toast.remove(), 400);
    }, 5000);
  }

  function updatePausePill(remainingSeconds) {
    const root = ensureShadowContainer();
    if (!floatingPillElement) {
      floatingPillElement = document.createElement("div");
      floatingPillElement.className = "fg-pill";
      root.appendChild(floatingPillElement);
    }

    const mins = Math.floor(remainingSeconds / 60);
    const secs = String(remainingSeconds % 60).padStart(2, "0");
    const label = document.createElement("span");
    label.textContent = `⏸ FocusGuard Paused (${mins}:${secs})`;
    const resumeBtn = document.createElement("button");
    resumeBtn.className = "fg-btn";
    resumeBtn.type = "button";
    resumeBtn.textContent = "Resume";
    resumeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      send({
        action: "resumeBlock",
        domain: window.location.hostname
      }, () => {
        window.location.reload();
      });
    });
    floatingPillElement.replaceChildren(label, resumeBtn);
  }

  function removePausePill() {
    if (floatingPillElement) {
      floatingPillElement.remove();
      floatingPillElement = null;
    }
  }

  // --------------------------------------------------------------------------
  // Heartbeat & Time Monitoring
  // --------------------------------------------------------------------------
  function startHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);

    heartbeatTimer = setInterval(() => {
      if (!isUserEngaged()) return;

      send({
        action: "heartbeat",
        domain: window.location.hostname,
        url: window.location.href,
        elapsedSeconds: 2
      }, (response) => {
        if (!response) return;

        // If site just became blocked
        if (response.blocked && response.blockUrl) {
          shutdown();
          window.location.replace(response.blockUrl);
          return;
        }

        // If site is paused
        if (response.paused) {
          isPaused = true;
          updatePausePill(response.pauseRemainingSeconds);
          return;
        }

        if (isPaused) {
          isPaused = false;
          removePausePill();
        }

        // Warning toasts. Thresholds: user-configured lead time, plus a final 60s notice.
        let minRemaining = null;
        if (response.hourlyRemainingSec !== null && response.hourlyRemainingSec !== undefined) {
          minRemaining = response.hourlyRemainingSec;
        }
        if (response.dailyRemainingSec !== null && response.dailyRemainingSec !== undefined) {
          if (minRemaining === null || response.dailyRemainingSec < minRemaining) {
            minRemaining = response.dailyRemainingSec;
          }
        }
        if (minRemaining === null) return;

        const warnSec = Number.isFinite(response.warningSeconds) ? response.warningSeconds : 120;
        if (warnSec <= 0) return; // user turned warnings off
        // Limits reset (new hour/day, or rule edited): allow warnings to fire again.
        for (const t of [...warnedThresholds]) {
          if (minRemaining > t) warnedThresholds.delete(t);
        }
        if (minRemaining <= 60 && !warnedThresholds.has(60)) {
          warnedThresholds.add(60);
          showWarningToast("FocusGuard Notice", "Only 1 minute remaining on this site!", true);
        } else if (warnSec > 60 && minRemaining <= warnSec && !warnedThresholds.has(warnSec)) {
          warnedThresholds.add(warnSec);
          const mins = Math.ceil(warnSec / 60);
          showWarningToast("FocusGuard Notice", `${mins} minute${mins === 1 ? "" : "s"} remaining on this site.`, false);
        }
      });
    }, 2000);
  }

  // --------------------------------------------------------------------------
  // Instant Check at document_start (retry while the service worker wakes up)
  // --------------------------------------------------------------------------
  function runInstantCheck(attempt = 0) {
    send({
      action: "checkStatus",
      url: window.location.href
    }, (response) => {
      if (!response) {
        if (attempt < 6) {
          setTimeout(() => runInstantCheck(attempt + 1), 75 * (attempt + 1));
        }
        return;
      }

      if (response.blocked && response.blockUrl) {
        isBlocked = true;
        if (document.documentElement) {
          document.documentElement.style.display = "none";
        }
        window.location.replace(response.blockUrl);
        return;
      }

      if (response.monitored) {
        isMonitored = true;
        if (response.paused) {
          isPaused = true;
          updatePausePill(response.pauseRemainingSeconds);
        }
        startHeartbeat();
      }
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.action === "focusguard_get_page_info") {
      sendResponse({
        url: window.location.href,
        domain: window.location.hostname
      });
      return true;
    }
    if (message.action === "focusguard_recheck") {
      runInstantCheck(0);
      sendResponse({ ok: true });
      return true;
    }
    if (message.action === "focusguard_force_redirect" && message.blockUrl) {
      isBlocked = true;
      window.location.replace(message.blockUrl);
      sendResponse({ ok: true });
      return true;
    }
    return false;
  });

  // Already-open tabs do not re-run document_start when a block is added mid-session.
  // Only poll while the tab is visible: background tabs re-check when they become visible,
  // so we do not wake the service worker every 2.5s for every open tab.
  function pollOnce() {
    if (isBlocked || document.visibilityState !== "visible") return;
    send({ action: "checkStatus", url: window.location.href }, (response) => {
      if (!response) return;
      if (response.blocked && response.blockUrl) {
        isBlocked = true;
        shutdown();
        if (document.documentElement) {
          document.documentElement.style.display = "none";
        }
        window.location.replace(response.blockUrl);
        return;
      }
      if (response.monitored && !heartbeatTimer) {
        isMonitored = true;
        if (response.paused) {
          isPaused = true;
          updatePausePill(response.pauseRemainingSeconds);
        }
        startHeartbeat();
      }
    });
  }

  function startEnforcementPoll() {
    if (enforcePollTimer) clearInterval(enforcePollTimer);
    enforcePollTimer = setInterval(pollOnce, 2500);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") pollOnce();
    });
  }

  runInstantCheck();
  startEnforcementPoll();

})();
