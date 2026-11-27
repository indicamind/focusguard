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
      window.location.protocol === "about:") {
    return;
  }

  let isMonitored = false;
  let isBlocked = false;
  let isPaused = false;
  let heartbeatTimer = null;
  let lastUserActivityTime = Date.now();
  let warnedThresholds = new Set();
  let floatingPillElement = null;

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
    toast.innerHTML = `
      <div style="font-size: 18px;">${isUrgent ? "⏳" : "⚠️"}</div>
      <div>
        <div style="font-weight: 600; font-size: 13px;">${title}</div>
        <div style="font-size: 12px; opacity: 0.85;">${message}</div>
      </div>
    `;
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
    floatingPillElement.innerHTML = `
      <span>⏸ FocusGuard Paused (${mins}:${secs})</span>
      <button class="fg-btn" id="fg-resume-btn">Resume</button>
    `;

    const resumeBtn = floatingPillElement.querySelector("#fg-resume-btn");
    if (resumeBtn) {
      resumeBtn.onclick = (e) => {
        e.stopPropagation();
        chrome.runtime.sendMessage({
          action: "resumeBlock",
          domain: window.location.hostname
        }, () => {
          window.location.reload();
        });
      };
    }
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

    heartbeatTimer = setInterval(async () => {
      if (!isUserEngaged()) return;

      try {
        chrome.runtime.sendMessage({
          action: "heartbeat",
          domain: window.location.hostname,
          elapsedSeconds: 2
        }, (response) => {
          if (chrome.runtime.lastError || !response) return;

          // If site just became blocked
          if (response.blocked && response.blockUrl) {
            clearInterval(heartbeatTimer);
            window.location.replace(response.blockUrl);
            return;
          }

          // If site is paused
          if (response.paused) {
            isPaused = true;
            updatePausePill(response.pauseRemainingSeconds);
          } else {
            if (isPaused) {
              isPaused = false;
              removePausePill();
            }

            // Check warning notifications
            let minRemaining = null;
            if (response.hourlyRemainingSec !== null && response.hourlyRemainingSec !== undefined) {
              minRemaining = response.hourlyRemainingSec;
            }
            if (response.dailyRemainingSec !== null && response.dailyRemainingSec !== undefined) {
              if (minRemaining === null || response.dailyRemainingSec < minRemaining) {
                minRemaining = response.dailyRemainingSec;
              }
            }

            if (minRemaining !== null) {
              if (minRemaining <= 60 && !warnedThresholds.has(60)) {
                warnedThresholds.add(60);
                showWarningToast("FocusGuard Notice", "Only 1 minute remaining on this site!", true);
              } else if (minRemaining <= 120 && !warnedThresholds.has(120)) {
                warnedThresholds.add(120);
                showWarningToast("FocusGuard Notice", "2 minutes remaining on this site.", false);
              }
            }
          }
        });
      } catch (err) {
        // Service worker might be cycling
      }
    }, 2000);
  }

  // --------------------------------------------------------------------------
  // Instant Check at document_start
  // --------------------------------------------------------------------------
  chrome.runtime.sendMessage({
    action: "checkStatus",
    url: window.location.href
  }, (response) => {
    if (chrome.runtime.lastError || !response) return;

    if (response.blocked && response.blockUrl) {
      isBlocked = true;
      // Immediately stop rendering to avoid flash of content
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

})();
