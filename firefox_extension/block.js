/**
 * FocusGuard - Block Page Controller
 */

document.addEventListener("DOMContentLoaded", () => {
  const urlParams = new URLSearchParams(window.location.search);
  const sourceUrl = urlParams.get("sourceUrl") || "";

  function isPlaceholderDomain(d) {
    if (!d) return true;
    const s = String(d).toLowerCase().trim().replace(/\s+/g, " ");
    if (s === "website" || s === "current website" || s === "browser system page") return true;
    if (s === "unknown tab" || s === "unknown" || s.includes("unknown tab")) return true;
    return false;
  }

  function hostnameFromUrl(url) {
    if (!url) return "";
    try {
      return url.includes("://") ? new URL(url).hostname.replace(/^www\./, "") : url;
    } catch (e) {
      return url;
    }
  }

  let domain = urlParams.get("domain") || "This website";
  if (isPlaceholderDomain(domain)) {
    const fromSource = hostnameFromUrl(sourceUrl);
    domain = fromSource || "This website";
  }
  // Where to send the user once a break/expiry lets them back in.
  // Prefer the exact page they were on; fall back to the bare hostname (never a "*." wildcard).
  function returnUrl() {
    if (/^https?:\/\//i.test(sourceUrl)) return sourceUrl;
    const host = String(domain || "").replace(/^\*\./, "");
    return host && !isPlaceholderDomain(host) && host !== "This website" ? `https://${host}/` : "";
  }

  const reason = urlParams.get("reason") || "limit_reached";
  const reasonText = urlParams.get("reasonText") || "Restricted by FocusGuard";
  const resetAtParam = urlParams.get("resetAt");
  const allowPauseParam = urlParams.get("allowPause");

  let isPauseAllowed = allowPauseParam === "true";
  let targetResetTimestamp = resetAtParam ? parseInt(resetAtParam, 10) : 0;

  // DOM elements
  const elDomain = document.getElementById("blocked-domain");
  const elSubheadlineDomain = document.getElementById("subheadline-domain");
  const elReason = document.getElementById("blocked-reason");
  const elCountdown = document.getElementById("countdown");
  const elResetDetail = document.getElementById("reset-detail");
  const elPauseContainer = document.getElementById("pause-container");
  const elStrictContainer = document.getElementById("strict-container");
  const elPauseDuration = document.getElementById("pause-duration");
  const btnPause = document.getElementById("btn-pause");
  const btnCloseTab = document.getElementById("btn-close-tab");
  const btnOpenOptions = document.getElementById("btn-open-options");

  // Extend elements
  const extendButtons = document.querySelectorAll(".btn-extend");
  const elExtendFeedback = document.getElementById("extend-feedback");
  const elCustomExtendRow = document.getElementById("custom-extend-row");
  const inputExtendVal = document.getElementById("input-extend-val");
  const selectExtendUnit = document.getElementById("select-extend-unit");
  const btnExtendApply = document.getElementById("btn-extend-apply");

  function renderDomainLabel(label) {
    const safe =
      !label || isPlaceholderDomain(label)
        ? "This website"
        : label;
    domain = safe;
    elDomain.textContent = safe;
    if (elSubheadlineDomain) elSubheadlineDomain.textContent = safe;
    document.title = `${safe} — Protected by FocusGuard`;
  }

  renderDomainLabel(domain);
  elReason.textContent = formatReason(reason, reasonText);

  // Last blocked site from storage (set on redirect) — most reliable label
  chrome.storage.local.get("focusguard_last_block", (stored) => {
    const last = stored && stored.focusguard_last_block;
    if (last && last.domain && !isPlaceholderDomain(last.domain)) {
      renderDomainLabel(last.domain);
    } else if (sourceUrl) {
      renderDomainLabel(hostnameFromUrl(sourceUrl));
    }
  });

  chrome.runtime.sendMessage(
    {
      action: "resolveBlockPageDomain",
      domain: urlParams.get("domain") || "",
      sourceUrl
    },
    (res) => {
      if (res && res.domain && !isPlaceholderDomain(res.domain)) {
        renderDomainLabel(res.domain);
      }
    }
  );

  // Set up Pause vs Strict Mode
  updatePauseModeUI(isPauseAllowed);

  function updatePauseModeUI(allowed) {
    if (allowed) {
      elPauseContainer.classList.remove("hidden");
      elStrictContainer.classList.add("hidden");
    } else {
      elPauseContainer.classList.add("hidden");
      elStrictContainer.classList.remove("hidden");
    }
  }

  // Format reason nicely
  function formatReason(code, text) {
    if (text && text.length > 0) return text;
    switch (code) {
      case "hourly_limit": return "Hourly limit reached";
      case "daily_limit": return "Daily limit reached";
      case "timed_block": return "Focus session active";
      case "schedule_block": return "Scheduled block active";
      case "permanent_block": return "Completely blocked";
      default: return "Access Restricted";
    }
  }

  // Timer loop
  let timerInterval = null;

  function updateTimer() {
    if (!targetResetTimestamp || isNaN(targetResetTimestamp)) {
      elCountdown.textContent = "LOCKED";
      elResetDetail.textContent = "Protected until block period completes";
      return;
    }

    const now = Date.now();
    const diffMs = targetResetTimestamp - now;

    if (diffMs <= 0) {
      elCountdown.textContent = "00:00:00";
      elResetDetail.textContent = "Time restriction expired. You may now continue.";
      if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
      }

      // Auto redirect back after 2 seconds
      setTimeout(() => {
        const back = returnUrl();
        if (back) window.location.href = back;
      }, 2000);
      return;
    }

    const totalSeconds = Math.floor(diffMs / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    const formattedTime = [
      String(hours).padStart(2, "0"),
      String(minutes).padStart(2, "0"),
      String(seconds).padStart(2, "0")
    ].join(":");

    elCountdown.textContent = formattedTime;

    const resetDate = new Date(targetResetTimestamp);
    elResetDetail.textContent = `Unlocks at ${resetDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
  }

  // Start timer loop
  updateTimer();
  timerInterval = setInterval(updateTimer, 1000);

  // Sync timers / pause state (do not use checkStatus domain — may be stale "unknown tab" rule)
  chrome.tabs.getCurrent((tab) => {
    const checkUrl = sourceUrl || domain;
    chrome.runtime.sendMessage({
      action: "checkStatus",
      url: checkUrl,
      tabId: tab && tab.id
    }, (res) => {
    if (res) {
      if (res.unblockTimestamp || res.resetTimestamp) {
        const liveTs = res.unblockTimestamp || res.resetTimestamp;
        if (liveTs > targetResetTimestamp) {
          targetResetTimestamp = liveTs;
        }
      }
      if (res.allowPause !== undefined) {
        isPauseAllowed = !!res.allowPause;
        updatePauseModeUI(isPauseAllowed);
      }
      if (res.reasonText && elReason) {
        elReason.textContent = res.reasonText;
      }
      updateTimer();
    }
  });
  });

  // --------------------------------------------------------------------------
  // Extend Block Actions
  // --------------------------------------------------------------------------
  function performExtend(dur, label, clickedButton) {
    extendButtons.forEach(b => {
      b.disabled = true;
    });
    if (btnExtendApply) btnExtendApply.disabled = true;

    let originalText = "";
    if (clickedButton) {
      originalText = clickedButton.textContent;
      clickedButton.textContent = "⏳...";
    }

    chrome.runtime.sendMessage({
      action: "extendBlock",
      domain: domain,
      additionalMinutes: dur,
      currentResetTimestamp: targetResetTimestamp
    }, (res) => {
      // Re-enable buttons
      extendButtons.forEach(b => {
        b.disabled = false;
      });
      if (btnExtendApply) btnExtendApply.disabled = false;
      if (clickedButton) {
        clickedButton.textContent = originalText;
      }

      if (chrome.runtime.lastError || !res || res.error) {
        const rawErrMsg = res?.error || chrome.runtime.lastError?.message || "Could not extend block.";
        let errMsg = rawErrMsg;
        if (rawErrMsg.includes("Unknown action: extendBlock")) {
          errMsg = "Firefox is running a stale background script. Open about:debugging, remove FocusGuard, and load this extension folder again.";
        }
        if (elExtendFeedback) {
          elExtendFeedback.textContent = `⚠️ ${errMsg}`;
          elExtendFeedback.className = "extend-feedback error";
          elExtendFeedback.classList.remove("hidden");
        } else {
          alert(errMsg);
        }
        return;
      }

      // Successfully extended!
      targetResetTimestamp = res.newUntil;

      // Ensure countdown interval is running
      if (timerInterval) clearInterval(timerInterval);
      timerInterval = setInterval(updateTimer, 1000);
      updateTimer();

      // Update URL query string in browser history so reloads keep extended timestamp
      try {
        const curUrl = new URL(window.location.href);
        curUrl.searchParams.set("resetAt", String(res.newUntil));
        window.history.replaceState({}, "", curUrl.toString());
      } catch (e) {}

      const newDate = new Date(res.newUntil);
      const newTimeStr = newDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const newTimeSecStr = newDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

      // Update pill reason tag
      if (elReason) {
        elReason.textContent = `Focus block active until ${newTimeStr}`;
      }
      if (elResetDetail) {
        elResetDetail.textContent = `Unlocks at ${newTimeSecStr}`;
      }

      // Hide custom row if open
      if (elCustomExtendRow) {
        elCustomExtendRow.classList.add("hidden");
      }

      // Show feedback banner
      if (elExtendFeedback) {
        elExtendFeedback.textContent = `✓ Block extended by ${label}! New unlock time: ${newTimeSecStr}.`;
        elExtendFeedback.className = "extend-feedback success";
        elExtendFeedback.classList.remove("hidden");

        setTimeout(() => {
          elExtendFeedback.classList.add("hidden");
        }, 5000);
      }
    });
  }

  extendButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const dur = btn.dataset.extend;
      if (dur === "custom") {
        if (elCustomExtendRow) {
          elCustomExtendRow.classList.toggle("hidden");
          if (!elCustomExtendRow.classList.contains("hidden") && inputExtendVal) {
            inputExtendVal.focus();
          }
        }
        return;
      }
      performExtend(dur, btn.textContent.trim(), btn);
    });
  });

  if (btnExtendApply) {
    btnExtendApply.addEventListener("click", () => {
      const val = parseInt(inputExtendVal?.value, 10) || 1;
      const unit = selectExtendUnit?.value || "hours";
      let minutes = val * 60;
      let label = `${val} ${unit}`;
      if (unit === "days") {
        minutes = val * 1440;
      } else if (unit === "minutes") {
        minutes = val;
      }
      performExtend(minutes, label, btnExtendApply);
    });
  }

  // --------------------------------------------------------------------------
  // Pause Button Action
  // --------------------------------------------------------------------------
  if (btnPause) {
    btnPause.addEventListener("click", () => {
      const duration = parseInt(elPauseDuration.value, 10) || 5;
      btnPause.disabled = true;
      btnPause.textContent = "Pausing...";

      chrome.runtime.sendMessage({
        action: "applyPause",
        domain: domain,
        durationMinutes: duration
      }, (response) => {
        if (chrome.runtime.lastError || !response || response.error) {
          alert(response?.error || "Could not pause this block.");
          btnPause.disabled = false;
          btnPause.textContent = "Take Break";
          return;
        }

        // Successfully paused! Redirect back to the blocked site
        const back = returnUrl();
        if (back) window.location.href = back;
      });
    });
  }

  // --------------------------------------------------------------------------
  // Convert Pausable Block into Hard Block (Strict Mode)
  // --------------------------------------------------------------------------
  const btnTriggerHardBlock = document.getElementById("btn-trigger-hard-block");
  const hardBlockRow = document.getElementById("hard-block-row");
  const hardBlockConfirmPanel = document.getElementById("hard-block-confirm-panel");
  const btnCancelHardBlock = document.getElementById("btn-cancel-hard-block");
  const btnConfirmHardBlock = document.getElementById("btn-confirm-hard-block");

  if (btnTriggerHardBlock) {
    btnTriggerHardBlock.addEventListener("click", () => {
      if (hardBlockRow) hardBlockRow.classList.add("hidden");
      if (hardBlockConfirmPanel) hardBlockConfirmPanel.classList.remove("hidden");
    });
  }

  if (btnCancelHardBlock) {
    btnCancelHardBlock.addEventListener("click", () => {
      if (hardBlockConfirmPanel) hardBlockConfirmPanel.classList.add("hidden");
      if (hardBlockRow) hardBlockRow.classList.remove("hidden");
    });
  }

  if (btnConfirmHardBlock) {
    btnConfirmHardBlock.addEventListener("click", () => {
      btnConfirmHardBlock.disabled = true;
      btnConfirmHardBlock.textContent = "Locking Down...";

      chrome.runtime.sendMessage({
        action: "convertToHardBlock",
        domain: domain
      }, (res) => {
        btnConfirmHardBlock.disabled = false;
        btnConfirmHardBlock.textContent = "Yes, Lock Down";

        if (chrome.runtime.lastError || !res || res.error) {
          const errMsg = res?.error || chrome.runtime.lastError?.message || "Could not convert to hard block.";
          if (elExtendFeedback) {
            elExtendFeedback.textContent = `⚠️ ${errMsg}`;
            elExtendFeedback.className = "extend-feedback error";
            elExtendFeedback.classList.remove("hidden");
          } else {
            alert(errMsg);
          }
          return;
        }

        // Successfully converted to Hard Block!
        isPauseAllowed = false;
        updatePauseModeUI(false);

        // Update URL parameter so reloads remain in Hard Block
        try {
          const curUrl = new URL(window.location.href);
          curUrl.searchParams.set("allowPause", "false");
          window.history.replaceState({}, "", curUrl.toString());
        } catch (e) {}

        // Show feedback banner
        if (elExtendFeedback) {
          elExtendFeedback.textContent = "🔒 Upgraded to Hard Block! Breaks are now permanently disabled until timer expires.";
          elExtendFeedback.className = "extend-feedback success";
          elExtendFeedback.classList.remove("hidden");

          setTimeout(() => {
            elExtendFeedback.classList.add("hidden");
          }, 6000);
        }
      });
    });
  }

  // Close Tab Button (window.close() only works for script-opened windows)
  function closeThisTab() {
    const tryRemove = (tabId) => {
      if (tabId == null) return false;
      chrome.tabs.remove(tabId, () => {
        if (chrome.runtime.lastError) {
          // Fallback: leave block page
          try {
            window.location.href = "about:blank";
          } catch (e) {
            window.close();
          }
        }
      });
      return true;
    };

    try {
      chrome.tabs.getCurrent((tab) => {
        if (tab && tryRemove(tab.id)) return;
        chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
          if (tabs && tabs[0] && tryRemove(tabs[0].id)) return;
          try {
            window.location.href = "about:blank";
          } catch (e) {
            window.close();
          }
        });
      });
    } catch (e) {
      try {
        window.location.href = "about:blank";
      } catch (err) {
        window.close();
      }
    }
  }

  if (btnCloseTab) {
    btnCloseTab.addEventListener("click", closeThisTab);
  }

  // Settings Dashboard Button
  if (btnOpenOptions) {
    btnOpenOptions.addEventListener("click", () => {
      chrome.runtime.openOptionsPage();
    });
  }

  // Mindful breathing guide cycle
  const breathText = document.getElementById("breath-text");
  const breathStages = [
    { text: "Inhale slowly...", duration: 4000 },
    { text: "Hold your breath...", duration: 4000 },
    { text: "Exhale gently...", duration: 4000 },
    { text: "Rest and be present...", duration: 4000 },
  ];
  let stageIndex = 0;

  function cycleBreathing() {
    if (!breathText) return;
    breathText.style.opacity = "0";
    setTimeout(() => {
      breathText.textContent = breathStages[stageIndex].text;
      breathText.style.opacity = "1";
      const dur = breathStages[stageIndex].duration;
      stageIndex = (stageIndex + 1) % breathStages.length;
      setTimeout(cycleBreathing, dur);
    }, 500);
  }
  setTimeout(cycleBreathing, 1000);

  // Rotating quotes
  const quotes = [
    { text: "It is not that we have a short time to live, but that we waste a lot of it.", author: "Seneca" },
    { text: "Focus is a muscle. The more you practice saying no to distractions, the stronger it gets.", author: "Cal Newport" },
    { text: "You will never reach your destination if you stop and throw stones at every dog that barks.", author: "Winston Churchill" },
    { text: "Simplicity boils down to two steps: Identify the essential. Eliminate the rest.", author: "Leo Babauta" },
    { text: "The secret of getting ahead is getting started.", author: "Mark Twain" }
  ];
  const randomQuote = quotes[Math.floor(Math.random() * quotes.length)];
  const elQuoteText = document.getElementById("quote-text");
  const elQuoteAuthor = document.getElementById("quote-author");
  if (elQuoteText && elQuoteAuthor) {
    elQuoteText.textContent = `"${randomQuote.text}"`;
    elQuoteAuthor.textContent = `— ${randomQuote.author}`;
  }
});
