/**
 * FocusGuard - Popup Controller
 */

document.addEventListener("DOMContentLoaded", async () => {
  let activeTabUrl = "";
  let activeTabId = null;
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

  function isPlaceholderDomain(domain) {
    if (!domain) return true;
    const s = String(domain).toLowerCase().trim();
    return s === "unknown tab" || s === "current website" || s === "website";
  }

  // Helper: Detect internal extension/browser system pages (never treat missing URL as internal)
  function isBrowserPrivilegedTabUrl(url) {
    if (url == null || url === "") return false;
    const lower = String(url).toLowerCase().trim();
    if (lower.startsWith("about:")) return true;
    if (/^(chrome|chrome-untrusted|chrome-search|devtools|edge|safari):/.test(lower)) return true;
    if (lower.startsWith("resource:") || lower.startsWith("view-source:")) return true;
    if (lower.startsWith("moz-extension:") && (lower.includes("newtab") || lower.includes("new-tab"))) {
      return true;
    }
    return isInternalOrSystemUrl(url);
  }

  function isInternalOrSystemUrl(urlOrDomain) {
    if (!urlOrDomain) return false;
    const s = String(urlOrDomain).toLowerCase().trim();
    if (/^(chrome-extension|moz-extension|safari-web-extension|chrome|chrome-untrusted|chrome-search|chrome-error|devtools|edge|about|safari|view-source):/.test(s)) {
      return true;
    }
    try {
      const extBase = chrome.runtime.getURL("").toLowerCase();
      if (extBase && s.startsWith(extBase)) return true;
    } catch (e) {}
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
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

  // The toolbar popup is not the browser window. Read the selected tab, then let the background confirm it.
  async function resolveActiveTabFromBrowser() {
    const pack = (tab) => {
      if (!tab || tab.id == null) return null;
      return { id: tab.id, url: tab.url || tab.pendingUrl || "" };
    };
    try {
      const current = await chrome.tabs.query({ active: true, currentWindow: true });
      const direct = pack(current && current[0]);
      if (direct && direct.url) return direct;
      const wins = await chrome.windows.getAll({ windowTypes: ["normal"] });
      const win = (wins || []).find((item) => item.focused) || (wins || [])[0];
      if (win && win.id != null) {
        const tabs = await chrome.tabs.query({ active: true, windowId: win.id });
        const picked = pack(tabs && tabs[0]);
        if (picked) return picked;
      }
      if (direct) return direct;
    } catch (e) {
      console.warn("Popup tab resolve:", e);
    }
    return { id: null, url: "" };
  }

  try {
    const resolved = await resolveActiveTabFromBrowser();
    activeTabUrl = resolved.url || "";
    activeTabId = resolved.id;
    await new Promise((resolve) => {
      chrome.runtime.sendMessage(
        {
          action: "getPopupTabContext",
          tabId: activeTabId,
          url: activeTabUrl
        },
        (ctx) => {
          if (!chrome.runtime.lastError && ctx) {
            if (ctx.id != null) activeTabId = ctx.id;
            if (ctx.url) activeTabUrl = ctx.url;
          }
          resolve();
        }
      );
    });
    if (activeTabUrl) {
      if (isBrowserPrivilegedTabUrl(activeTabUrl) || isInternalOrSystemUrl(activeTabUrl)) {
        if (activeTabUrl.toLowerCase().includes("options.html")) {
          activeDomain = "FocusGuard Dashboard";
        } else if (activeTabUrl.toLowerCase().includes("block.html")) {
          activeDomain = "FocusGuard Block Screen";
        } else if (activeTabUrl.toLowerCase().startsWith("about:newtab") || activeTabUrl.toLowerCase().startsWith("about:home")) {
          activeDomain = "Firefox New Tab";
        } else {
          activeDomain = "Browser System Page";
        }
      } else {
        activeDomain = normalizeDomain(activeTabUrl) || "Current Website";
      }
    } else {
      activeDomain = "Unknown tab";
    }
  } catch (err) {
    console.error("Tab query failed:", err);
    activeDomain = "Unknown tab";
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

  // Start Quick Focus Block (resolve site in background — popup tab URL is unreliable in Firefox)
  btnStartFocus.addEventListener("click", () => {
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

    const resetBtn = () => {
      btnStartFocus.disabled = false;
      btnStartFocus.textContent = "Start Focus Block";
    };

    chrome.runtime.sendMessage({
      action: "resolveActiveSiteForBlock",
      tabId: activeTabId,
      domainHint: activeDomain,
      urlHint: activeTabUrl
    }, (resolved) => {
      if (chrome.runtime.lastError) {
        alert(chrome.runtime.lastError.message);
        resetBtn();
        return;
      }
      if (!resolved || resolved.error || !resolved.domain) {
        alert(resolved?.error || "Could not detect this page. Click the website tab, then open FocusGuard and try again.");
        resetBtn();
        return;
      }
      if (isInternalOrSystemUrl(resolved.tabUrl || "") || isInternalOrSystemUrl(resolved.domain)) {
        alert("Cannot restrict FocusGuard dashboard or browser system pages.");
        resetBtn();
        return;
      }

      activeDomain = resolved.domain;
      activeTabId = resolved.tabId != null ? resolved.tabId : activeTabId;
      if (resolved.tabUrl) activeTabUrl = resolved.tabUrl;

    chrome.runtime.sendMessage({
      action: "startTimedBlock",
      domain: resolved.domain,
      durationMinutes: finalDuration,
      allowPause: allowPause,
      tabId: resolved.tabId
    }, (response) => {
      if (chrome.runtime.lastError) {
        alert(chrome.runtime.lastError.message);
        resetBtn();
        return;
      }
      if (response && response.error) {
        alert(response.error);
        resetBtn();
        return;
      }
      if (response && response.success) {
        const closePopup = () => window.close();
        if (response.blockUrl && response.tabId != null) {
          chrome.tabs.update(response.tabId, { url: response.blockUrl }, closePopup);
        } else if (response.blockUrl) {
          chrome.tabs.query({ active: true, lastFocusedWindow: true, windowType: "normal" }, (tabs) => {
            if (tabs && tabs[0]) {
              chrome.tabs.update(tabs[0].id, { url: response.blockUrl }, closePopup);
            } else {
              closePopup();
            }
          });
        } else {
          alert("Block was saved but the redirect failed. Refresh the page or reload the extension.");
          resetBtn();
        }
      } else {
        alert("Could not start focus block. Reload FocusGuard at about:debugging.");
        resetBtn();
      }
    });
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
      url: activeTabUrl,
      tabId: activeTabId
    }, (response) => {
      if (chrome.runtime.lastError || !response) return;

      const { currentSite, rules, todayUsage, tabUrl, tabId } = response;

      // Prefer URL resolved in background (popup tab query is unreliable in Firefox)
      if (tabUrl) {
        activeTabUrl = tabUrl;
        if (tabId != null) activeTabId = tabId;
        if (isBrowserPrivilegedTabUrl(activeTabUrl) || isInternalOrSystemUrl(activeTabUrl)) {
          if (activeTabUrl.toLowerCase().includes("options.html")) {
            activeDomain = "FocusGuard Dashboard";
          } else if (activeTabUrl.toLowerCase().includes("block.html")) {
            activeDomain = "FocusGuard Block Screen";
          } else if (
            activeTabUrl.toLowerCase().startsWith("about:newtab") ||
            activeTabUrl.toLowerCase().startsWith("about:home")
          ) {
            activeDomain = "Firefox New Tab";
          } else {
            activeDomain = "Browser System Page";
          }
        } else {
          activeDomain = normalizeDomain(activeTabUrl) || "Current Website";
        }
      }

      const isRealInternal =
        Boolean(activeTabUrl) &&
        (isBrowserPrivilegedTabUrl(activeTabUrl) || isInternalOrSystemUrl(activeTabUrl));
      const isUrlMissing = !activeTabUrl;

      if (isRealInternal) {
        const isDashboard = activeTabUrl.toLowerCase().includes("options.html");
        const isBlock = activeTabUrl.toLowerCase().includes("block.html");
        const isNewTab =
          activeTabUrl.toLowerCase().startsWith("about:newtab") ||
          activeTabUrl.toLowerCase().startsWith("about:home");
        const title = isDashboard
          ? "FocusGuard Dashboard"
          : isBlock
          ? "FocusGuard Block Screen"
          : isNewTab
          ? "Firefox New Tab"
          : "Browser System Page";
        const pill = isDashboard ? "Settings Page" : isNewTab ? "New Tab" : "System Page";

        elCurDomain.textContent = title;
        elCurStatusPill.textContent = pill;
        elCurStatusPill.className = "site-status status-system";
        if (elCurrentCard) elCurrentCard.classList.add("card-system");

        elMonitoredPanel.classList.add("hidden");
        elUnmonitoredPanel.classList.add("hidden");
        if (elSystemPanel) {
          elSystemPanel.classList.remove("hidden");
          const desc = document.getElementById("system-panel-desc");
          if (desc) {
            desc.textContent = isNewTab
              ? "Firefox’s new tab page cannot be focus-blocked. Open a website tab to start a block."
              : "You are viewing a FocusGuard or browser system page. These are always exempt from restrictions.";
          }
        }
        if (elQuickBlockCard) elQuickBlockCard.classList.add("hidden");
      } else if (isUrlMissing) {
        elCurDomain.textContent = "Could not detect page";
        elCurStatusPill.textContent = "No URL";
        elCurStatusPill.className = "site-status status-unmonitored";
        if (elCurrentCard) elCurrentCard.classList.remove("card-system");
        elMonitoredPanel.classList.add("hidden");
        elUnmonitoredPanel.classList.remove("hidden");
        if (elSystemPanel) elSystemPanel.classList.add("hidden");
        if (elQuickBlockCard) elQuickBlockCard.classList.remove("hidden");
        if (btnStartFocus) btnStartFocus.disabled = true;
        const unmonitoredMsg = elUnmonitoredPanel.querySelector(".text-sm");
        if (unmonitoredMsg) {
          unmonitoredMsg.textContent =
            "Firefox did not expose this tab’s URL. Reload the extension at about:debugging, or click the page once and open the popup again.";
        }
      } else {
        if (elCurrentCard) elCurrentCard.classList.remove("card-system");
        if (elSystemPanel) elSystemPanel.classList.add("hidden");
        if (elQuickBlockCard) elQuickBlockCard.classList.remove("hidden");
        if (btnStartFocus) btnStartFocus.disabled = isPlaceholderDomain(activeDomain);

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
      elRulesMiniList.replaceChildren();

      if (allRules.length === 0) {
        const empty = document.createElement("div");
        empty.className = "text-xs text-muted";
        empty.style.textAlign = "center";
        empty.style.padding = "6px";
        empty.textContent = "No rules yet.";
        elRulesMiniList.appendChild(empty);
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

          const nameRow = document.createElement("div");
          const domainEl = document.createElement("span");
          domainEl.className = "mini-rule-domain";
          domainEl.textContent = r.domain || "";
          nameRow.appendChild(domainEl);
          if (!r.allowPause) {
            const lockEl = document.createElement("span");
            lockEl.title = "Strict Mode (No Pause)";
            lockEl.style.marginLeft = "4px";
            lockEl.style.fontSize = "10px";
            lockEl.textContent = "🔒";
            nameRow.appendChild(lockEl);
          }

          const statusRow = document.createElement("div");
          statusRow.className = "mini-rule-status";
          const summaryEl = document.createElement("span");
          summaryEl.textContent = ruleSummary;
          const usageEl = document.createElement("span");
          usageEl.style.opacity = "0.7";
          usageEl.style.marginLeft = "4px";
          usageEl.textContent = `(${dUsageMins}m today)`;
          statusRow.append(summaryEl, usageEl);
          item.append(nameRow, statusRow);
          elRulesMiniList.appendChild(item);
        });
      }
    });
  }

  loadPopupData();
});
