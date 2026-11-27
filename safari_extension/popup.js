/**
 * FocusGuard - Popup Controller
 */

document.addEventListener("DOMContentLoaded", async () => {
  let activeTabUrl = "";
  let activeDomain = "";
  let selectedFocusMinutes = 30;

  // DOM Elements
  const elCurDomain = document.getElementById("cur-domain");
  const elCurStatusPill = document.getElementById("cur-status-pill");
  const elCurrentCard = document.querySelector(".current-card");
  const elMonitoredPanel = document.getElementById("monitored-panel");
  const elUnmonitoredPanel = document.getElementById("unmonitored-panel");
  const elSystemPanel = document.getElementById("system-panel");
  const btnQuickAdd = document.getElementById("btn-quick-add");

  const elMeterHourlyRow = document.getElementById("meter-hourly-row");
  const elMeterHourlyText = document.getElementById("meter-hourly-text");
  const elMeterHourlyFill = document.getElementById("meter-hourly-fill");

  const elMeterDailyRow = document.getElementById("meter-daily-row");
  const elMeterDailyText = document.getElementById("meter-daily-text");
  const elMeterDailyFill = document.getElementById("meter-daily-fill");

  const elPauseActiveRow = document.getElementById("pause-active-row");
  const elPauseCountdownText = document.getElementById("pause-countdown-text");
  const btnResumeBlock = document.getElementById("btn-resume-block");
  const elPauseButtonRow = document.getElementById("pause-button-row");
  const elStrictModeIndicator = document.getElementById("strict-mode-indicator");

  const chips = document.querySelectorAll(".duration-chips .chip");
  const checkAllowPause = document.getElementById("check-allow-pause");
  const btnStartFocus = document.getElementById("btn-start-focus");
  const elQuickBlockCard = document.getElementById("quick-block-card");

  const elRuleCountBadge = document.getElementById("rule-count-badge");
  const elRulesMiniList = document.getElementById("rules-mini-list");
  const btnOpenSettings = document.getElementById("btn-open-settings");
  const btnDashboard = document.getElementById("btn-dashboard");
  const elCustomRow = document.getElementById("custom-duration-row");
  const inputCustomVal = document.getElementById("input-custom-val");
  const selectCustomUnit = document.getElementById("select-custom-unit");

  // Helper: Detect internal extension/browser system pages
  function isInternalOrSystemUrl(urlOrDomain) {
    if (!urlOrDomain) return true;
    const s = urlOrDomain.toLowerCase().trim();
    if (
      s.startsWith("safari-web-extension:") ||
      s.startsWith("chrome-extension:") ||
      s.startsWith("moz-extension:") ||
      s.startsWith("about:") ||
      s.startsWith("safari:") ||
      s.startsWith("chrome:") ||
      s.startsWith("edge:") ||
      s.includes("options.html") ||
      s.includes("block.html") ||
      s.includes("popup.html")
    ) {
      return true;
    }
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (uuidPattern.test(s)) return true;
    return false;
  }

  // Format seconds to nice text
  function formatMinutes(seconds) {
    const mins = Math.floor(seconds / 60);
    return `${mins}m`;
  }

  // Clean and normalize hostname
  function normalizeDomain(urlOrDomain) {
    if (!urlOrDomain) return "";
    try {
      let hostname = urlOrDomain;
      if (urlOrDomain.includes("://")) {
        hostname = new URL(urlOrDomain).hostname;
      } else if (urlOrDomain.includes("/")) {
        hostname = urlOrDomain.split("/")[0];
      }
      hostname = hostname.toLowerCase().trim();
      if (hostname.startsWith("www.") && hostname.length > 4) {
        hostname = hostname.substring(4);
      }
      if (hostname.startsWith("m.") && hostname.split(".").length > 2) {
        hostname = hostname.substring(2);
      }
      if (hostname.includes(":")) hostname = hostname.split(":")[0];
      return hostname;
    } catch (e) {
      return urlOrDomain.toLowerCase().trim();
    }
  }

  // Get active tab
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs && tabs.length > 0 && tabs[0].url) {
      activeTabUrl = tabs[0].url;
      if (isInternalOrSystemUrl(activeTabUrl)) {
        if (activeTabUrl.toLowerCase().includes("options.html")) {
          activeDomain = "FocusGuard Dashboard";
        } else if (activeTabUrl.toLowerCase().includes("block.html")) {
          activeDomain = "FocusGuard Block Screen";
        } else {
          activeDomain = "Browser System Page";
        }
      } else {
        try {
          activeDomain = normalizeDomain(activeTabUrl) || "Current Website";
        } catch (e) {
          activeDomain = "Current Website";
        }
      }
    }
  } catch (err) {
    console.error("Tab query failed:", err);
  }

  // Handle open options
  const openOptions = () => {
    chrome.runtime.openOptionsPage();
  };
  btnOpenSettings.addEventListener("click", openOptions);
  btnDashboard.addEventListener("click", openOptions);

  // Setup focus duration chips
  chips.forEach((chip) => {
    chip.addEventListener("click", () => {
      chips.forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      const minVal = chip.dataset.min;
      if (minVal === "custom") {
        if (elCustomRow) elCustomRow.classList.remove("hidden");
        selectedFocusMinutes = "custom";
        if (inputCustomVal) inputCustomVal.focus();
      } else {
        if (elCustomRow) elCustomRow.classList.add("hidden");
        if (minVal === "until_midnight") {
          selectedFocusMinutes = "until_midnight";
        } else {
          selectedFocusMinutes = parseInt(minVal, 10);
        }
      }
    });
  });

  // Start Quick Focus Block
  btnStartFocus.addEventListener("click", () => {
    if (!activeDomain || activeDomain === "Current Website" || isInternalOrSystemUrl(activeTabUrl) || isInternalOrSystemUrl(activeDomain)) {
      alert("Cannot restrict FocusGuard dashboard or browser system pages.");
      return;
    }
    const allowPause = checkAllowPause.checked;

    let finalDuration = selectedFocusMinutes;
    if (finalDuration === "custom") {
      const val = parseFloat(inputCustomVal.value) || 1;
      const unit = selectCustomUnit.value;
      if (unit === "hours") {
        finalDuration = Math.round(val * 60);
      } else if (unit === "days") {
        finalDuration = Math.round(val * 24 * 60);
      } else {
        finalDuration = Math.round(val);
      }
    }

    btnStartFocus.disabled = true;
    btnStartFocus.textContent = "Locking...";

    chrome.runtime.sendMessage({
      action: "startTimedBlock",
      domain: activeDomain,
      durationMinutes: finalDuration,
      allowPause: allowPause
    }, (response) => {
      if (response && response.success) {
        // Reload active tab so block page appears immediately
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          if (tabs && tabs[0]) {
            chrome.tabs.reload(tabs[0].id);
          }
          window.close();
        });
      }
    });
  });

  // Quick Add site restriction
  btnQuickAdd.addEventListener("click", () => {
    if (!activeDomain || isInternalOrSystemUrl(activeTabUrl) || isInternalOrSystemUrl(activeDomain)) {
      return;
    }
    // Add default 15m hourly / 45m daily limit with allowPause = true
    chrome.runtime.sendMessage({ action: "getPopupData", url: activeTabUrl }, (res) => {
      const rules = res?.rules || [];
      const exists = rules.some(r => normalizeDomain(r.domain) === activeDomain);
      if (!exists) {
        const newRule = {
          id: "rule_" + Date.now(),
          domain: activeDomain,
          enabled: true,
          hourlyLimitMinutes: 15,
          dailyLimitMinutes: 45,
          blockMode: "limit_only",
          allowPause: true,
          maxPausesPerDay: 3,
          createdAt: Date.now()
        };
        rules.push(newRule);
        chrome.runtime.sendMessage({ action: "saveRules", rules }, () => {
          loadPopupData();
        });
      }
    });
  });

  // Pause break buttons (+5m, +15m)
  document.querySelectorAll("[data-pause]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const duration = parseInt(btn.dataset.pause, 10);
      chrome.runtime.sendMessage({
        action: "applyPause",
        domain: activeDomain,
        durationMinutes: duration
      }, (res) => {
        if (res && res.error) {
          alert(res.error);
        } else {
          loadPopupData();
        }
      });
    });
  });

  // Resume Block button
  btnResumeBlock.addEventListener("click", () => {
    chrome.runtime.sendMessage({
      action: "resumeBlock",
      domain: activeDomain
    }, () => {
      loadPopupData();
    });
  });

  // Turn into Hard Block button from Popup
  const btnPopupTurnHard = document.getElementById("btn-popup-turn-hard");
  if (btnPopupTurnHard) {
    btnPopupTurnHard.addEventListener("click", () => {
      if (!activeDomain) return;
      if (confirm(`🔒 Turn ${activeDomain} into a Hard Block?\n\nBreaks and pausing will be completely disabled until the block expires.`)) {
        btnPopupTurnHard.disabled = true;
        btnPopupTurnHard.textContent = "Locking...";
        chrome.runtime.sendMessage({
          action: "convertToHardBlock",
          domain: activeDomain
        }, () => {
          loadPopupData();
        });
      }
    });
  }

  // Load and render all popup data
  function loadPopupData() {
    chrome.runtime.sendMessage({
      action: "getPopupData",
      url: activeTabUrl
    }, (response) => {
      if (chrome.runtime.lastError || !response) return;

      const { currentSite, rules, todayUsage } = response;

      // Check if viewing internal / dashboard page
      const isInternal = isInternalOrSystemUrl(activeTabUrl) || (currentSite && currentSite.isInternal);
      if (isInternal) {
        const isDashboard = activeTabUrl.toLowerCase().includes("options.html");
        const isBlock = activeTabUrl.toLowerCase().includes("block.html");
        const title = isDashboard ? "FocusGuard Dashboard" : isBlock ? "FocusGuard Block Screen" : "Browser System Page";
        const pill = isDashboard ? "Settings Page" : "System Page";

        elCurDomain.textContent = title;
        elCurStatusPill.textContent = pill;
        elCurStatusPill.className = "site-status status-system";
        if (elCurrentCard) elCurrentCard.classList.add("card-system");

        elMonitoredPanel.classList.add("hidden");
        elUnmonitoredPanel.classList.add("hidden");
        if (elSystemPanel) elSystemPanel.classList.remove("hidden");
        if (elQuickBlockCard) elQuickBlockCard.classList.add("hidden");
      } else {
        if (elCurrentCard) elCurrentCard.classList.remove("card-system");
        if (elSystemPanel) elSystemPanel.classList.add("hidden");
        if (elQuickBlockCard) elQuickBlockCard.classList.remove("hidden");

        // Update Domain Title
        elCurDomain.textContent = activeDomain || "Website";

        // Monitored vs Unmonitored
        if (currentSite && currentSite.monitored) {
          elMonitoredPanel.classList.remove("hidden");
          elUnmonitoredPanel.classList.add("hidden");

          const rule = currentSite.rule || {};
          const usage = currentSite.usage || { daySeconds: 0, hourSeconds: 0 };

          // Status Pill
          if (currentSite.blocked) {
            elCurStatusPill.textContent = "BLOCKED";
            elCurStatusPill.className = "site-status status-blocked";
          } else if (currentSite.paused) {
            const pauseMins = Math.ceil(currentSite.pauseRemainingSeconds / 60);
            elCurStatusPill.textContent = `PAUSED (${pauseMins}m)`;
            elCurStatusPill.className = "site-status status-paused";
          } else {
            elCurStatusPill.textContent = "ACTIVE";
            elCurStatusPill.className = "site-status status-active";
          }

          // Hourly Meter
          if (rule.hourlyLimitMinutes > 0) {
            elMeterHourlyRow.classList.remove("hidden");
            const usedMin = Math.floor(usage.hourSeconds / 60);
            const limitMin = rule.hourlyLimitMinutes;
            const pct = Math.min(100, Math.round((usage.hourSeconds / (limitMin * 60)) * 100));
            elMeterHourlyText.textContent = `${usedMin}m / ${limitMin}m`;
            elMeterHourlyFill.style.width = `${pct}%`;
            elMeterHourlyFill.className = `progress-bar-fill ${pct >= 90 ? "fill-danger" : pct >= 70 ? "fill-warning" : ""}`;
          } else {
            elMeterHourlyRow.classList.add("hidden");
          }

          // Daily Meter
          if (rule.dailyLimitMinutes > 0) {
            elMeterDailyRow.classList.remove("hidden");
            const usedMin = Math.floor(usage.daySeconds / 60);
            const limitMin = rule.dailyLimitMinutes;
            const pct = Math.min(100, Math.round((usage.daySeconds / (limitMin * 60)) * 100));
            elMeterDailyText.textContent = `${usedMin}m / ${limitMin}m`;
            elMeterDailyFill.style.width = `${pct}%`;
            elMeterDailyFill.className = `progress-bar-fill ${pct >= 90 ? "fill-danger" : pct >= 70 ? "fill-warning" : ""}`;
          } else {
            elMeterDailyRow.classList.add("hidden");
          }

          // Pause Controls / Strict Mode Indicator
          if (currentSite.paused) {
            elPauseActiveRow.classList.remove("hidden");
            elPauseButtonRow.classList.add("hidden");
            elStrictModeIndicator.classList.add("hidden");
            const pMin = Math.floor(currentSite.pauseRemainingSeconds / 60);
            const pSec = String(currentSite.pauseRemainingSeconds % 60).padStart(2, "0");
            elPauseCountdownText.textContent = `⏸ Paused: ${pMin}:${pSec} left`;
          } else {
            elPauseActiveRow.classList.add("hidden");
            if (rule.allowPause) {
              elPauseButtonRow.classList.remove("hidden");
              elStrictModeIndicator.classList.add("hidden");
            } else {
              elPauseButtonRow.classList.add("hidden");
              elStrictModeIndicator.classList.remove("hidden");
            }
          }

        } else {
          // Not monitored
          elMonitoredPanel.classList.add("hidden");
          elUnmonitoredPanel.classList.remove("hidden");
          elCurStatusPill.textContent = "Unrestricted";
          elCurStatusPill.className = "site-status status-unmonitored";
        }
      }

      // Rules summary list
      const allRules = rules || [];
      elRuleCountBadge.textContent = String(allRules.length);
      elRulesMiniList.innerHTML = "";

      if (allRules.length === 0) {
        elRulesMiniList.innerHTML = '<div class="text-xs text-muted" style="text-align: center; padding: 6px;">No rules yet.</div>';
      } else {
        allRules.slice(0, 4).forEach((r) => {
          const item = document.createElement("div");
          item.className = "mini-rule-item";
          const dUsage = todayUsage[r.domain]?.totalSeconds || 0;
          const dUsageMins = Math.floor(dUsage / 60);
          let ruleSummary = "";
          if (r.blockMode === "timed") {
            ruleSummary = "Timed Block";
          } else if (r.hourlyLimitMinutes > 0 && r.dailyLimitMinutes > 0) {
            ruleSummary = `${r.hourlyLimitMinutes}m/hr · ${r.dailyLimitMinutes}m/day`;
          } else if (r.dailyLimitMinutes > 0) {
            ruleSummary = `${r.dailyLimitMinutes}m/day`;
          } else if (r.hourlyLimitMinutes > 0) {
            ruleSummary = `${r.hourlyLimitMinutes}m/hr`;
          } else {
            ruleSummary = "Monitored";
          }

          item.innerHTML = `
            <div>
              <span class="mini-rule-domain">${r.domain}</span>
              ${!r.allowPause ? '<span title="Strict Mode (No Pause)" style="margin-left: 4px; font-size: 10px;">🔒</span>' : ''}
            </div>
            <div class="mini-rule-status">
              <span>${ruleSummary}</span>
              <span style="opacity: 0.7; margin-left: 4px;">(${dUsageMins}m today)</span>
            </div>
          `;
          elRulesMiniList.appendChild(item);
        });
      }
    });
  }

  loadPopupData();
});
