/**
 * FocusGuard - Options & Dashboard Controller
 */

document.addEventListener("DOMContentLoaded", () => {
  let loadedRules = [];
  let loadedSettings = {};
  let loadedUsage = {};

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

  // Helper: Detect internal extension/browser system pages.
  // Must be strict: substring checks such as "block.html" would exempt any site whose URL merely
  // contains that text.
  function isInternalOrSystemTarget(urlOrDomain) {
    if (!urlOrDomain) return true;
    const s = String(urlOrDomain).toLowerCase().trim();
    if (!s) return true;
    if (/^(chrome-extension|moz-extension|safari-web-extension|chrome|chrome-untrusted|chrome-search|chrome-error|devtools|edge|about|safari|view-source|file|data|blob|javascript):/.test(s)) {
      return true;
    }
    try {
      const extBase = chrome.runtime.getURL("").toLowerCase();
      if (extBase && s.startsWith(extBase)) return true;
    } catch (e) {}
    const host = normalizeDomain(s);
    if (/^[a-p]{32}$/.test(host)) return true;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(host)) return true;
    return false;
  }

  // Persist rules via the service worker. The worker enforces Strict Mode itself and can reject
  // the write, so surface that instead of pretending it worked.
  function saveRulesToBackground(done) {
    chrome.runtime.sendMessage({ action: "saveRules", rules: loadedRules }, (res) => {
      const err = (res && res.error) || (chrome.runtime.lastError && chrome.runtime.lastError.message);
      if (err) alert(`🔒 ${err}`);
      done(err ? String(err) : null);
    });
  }

  // Tab Navigation Elements
  const navItems = document.querySelectorAll(".nav-item");
  const tabPanes = document.querySelectorAll(".tab-pane");
  const tabTitle = document.getElementById("tab-title");
  const tabSubtitle = document.getElementById("tab-subtitle");

  const tabMeta = {
    "tab-rules": {
      title: "Website Access & Limits",
      subtitle: "Configure hourly and daily limits or complete blocks with flexible or strict modes."
    },
    "tab-analytics": {
      title: "Usage & Productivity Analytics",
      subtitle: "See where your time went today on monitored websites."
    },
    "tab-security": {
      title: "Strict Mode & Lockdown Settings",
      subtitle: "Enforce unbreakable focus sessions and customize friction safeguards."
    },
    "tab-backup": {
      title: "Backup & Restore Rules",
      subtitle: "Export your focus configurations or restore from an existing JSON backup."
    }
  };

  navItems.forEach((btn) => {
    btn.addEventListener("click", () => {
      const tabId = btn.dataset.tab;
      navItems.forEach((n) => n.classList.remove("active"));
      tabPanes.forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      const targetPane = document.getElementById(tabId);
      if (targetPane) targetPane.classList.add("active");

      if (tabMeta[tabId]) {
        tabTitle.textContent = tabMeta[tabId].title;
        tabSubtitle.textContent = tabMeta[tabId].subtitle;
      }

      if (tabId === "tab-analytics") renderAnalytics();
    });
  });

  // Table & Stats Elements
  const elRulesTableBody = document.getElementById("rules-table-body");
  const elNoRulesMessage = document.getElementById("no-rules-message");
  const elStatTotalRules = document.getElementById("stat-total-rules");
  const elStatStrictRules = document.getElementById("stat-strict-rules");
  const elStatTodayTime = document.getElementById("stat-today-time");

  // Modal Elements
  const elModal = document.getElementById("rule-modal");
  const elModalTitle = document.getElementById("modal-title");
  const btnAddRule = document.getElementById("btn-add-rule");
  const btnEmptyAdd = document.getElementById("btn-empty-add");
  const btnModalClose = document.getElementById("btn-modal-close");
  const btnModalCancel = document.getElementById("btn-modal-cancel");
  const ruleForm = document.getElementById("rule-form");

  const formRuleId = document.getElementById("form-rule-id");
  const formDomain = document.getElementById("form-domain");
  const formHourlyLimit = document.getElementById("form-hourly-limit");
  const formDailyLimit = document.getElementById("form-daily-limit");
  const formBlockMode = document.getElementById("form-block-mode");
  const groupTimedBlock = document.getElementById("group-timed-block");
  const formTimedDuration = document.getElementById("form-timed-duration");
  const groupScheduleBlock = document.getElementById("group-schedule-block");
  const formScheduleStart = document.getElementById("form-schedule-start");
  const formScheduleEnd = document.getElementById("form-schedule-end");
  const formMaxPauses = document.getElementById("form-max-pauses");
  const groupMaxPauses = document.getElementById("group-max-pauses");

  // Instant Block Modal Elements
  const btnTopBlockNow = document.getElementById("btn-top-block-now");
  const elInstantModal = document.getElementById("instant-block-modal");
  const elInstantModalTitle = document.getElementById("instant-modal-title");
  const btnInstantModalClose = document.getElementById("btn-instant-modal-close");
  const btnInstantCancel = document.getElementById("btn-instant-cancel");
  const instantBlockForm = document.getElementById("instant-block-form");
  const instantDomainSelectWrapper = document.getElementById("instant-domain-select-wrapper");
  const instantDomainSelect = document.getElementById("instant-domain-select");
  const instantDomainInput = document.getElementById("instant-domain-input");
  const instantDomainHint = document.getElementById("instant-domain-hint");
  const instantDurationBtns = document.querySelectorAll(".instant-duration-grid .duration-btn");
  const btnInstantConfirm = document.getElementById("btn-instant-confirm");

  let selectedInstantDuration = "30";
  let activeInstantTargetDomain = "";

  // Duration button clicks
  instantDurationBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      instantDurationBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      selectedInstantDuration = btn.dataset.dur;
    });
  });

  function openInstantBlockModal(targetDomain = null) {
    activeInstantTargetDomain = targetDomain;

    // Reset duration to 30m
    instantDurationBtns.forEach((b) => b.classList.remove("active"));
    const defaultBtn = document.querySelector('.instant-duration-grid .duration-btn[data-dur="30"]');
    if (defaultBtn) defaultBtn.classList.add("active");
    selectedInstantDuration = "30";

    if (targetDomain) {
      elInstantModalTitle.textContent = `Block ${targetDomain} Immediately`;
      instantDomainSelectWrapper.classList.add("hidden");
      instantDomainInput.classList.remove("hidden");
      instantDomainInput.value = targetDomain;
      instantDomainInput.disabled = true;
      instantDomainHint.textContent = `Website to be locked: ${targetDomain}`;

      const rule = loadedRules.find((r) => r.domain === targetDomain);
      if (rule) {
        const pauseRadio = document.querySelector(`input[name="instant-allow-pause"][value="${rule.allowPause ? 'true' : 'false'}"]`);
        if (pauseRadio) pauseRadio.checked = true;
      }
    } else {
      elInstantModalTitle.textContent = "Block Website Immediately";
      instantDomainSelectWrapper.classList.remove("hidden");
      instantDomainInput.classList.add("hidden");
      instantDomainInput.disabled = false;
      instantDomainInput.value = "";
      instantDomainHint.textContent = "Choose a monitored website or enter any custom domain.";

      instantDomainSelect.replaceChildren();
      if (loadedRules.length > 0) {
        loadedRules.forEach((r) => {
          const opt = document.createElement("option");
          opt.value = r.domain;
          opt.textContent = r.domain;
          instantDomainSelect.appendChild(opt);
        });
        const optCustom = document.createElement("option");
        optCustom.value = "__custom__";
        optCustom.textContent = "✎ Enter Custom Domain...";
        instantDomainSelect.appendChild(optCustom);
      } else {
        const optCustom = document.createElement("option");
        optCustom.value = "__custom__";
        optCustom.textContent = "Enter Domain...";
        instantDomainSelect.appendChild(optCustom);
        instantDomainInput.classList.remove("hidden");
      }

      instantDomainSelect.onchange = () => {
        if (instantDomainSelect.value === "__custom__") {
          instantDomainInput.classList.remove("hidden");
          instantDomainInput.focus();
        } else {
          instantDomainInput.classList.add("hidden");
          const selectedRule = loadedRules.find((r) => r.domain === instantDomainSelect.value);
          if (selectedRule) {
            const pauseRadio = document.querySelector(`input[name="instant-allow-pause"][value="${selectedRule.allowPause ? 'true' : 'false'}"]`);
            if (pauseRadio) pauseRadio.checked = true;
          }
        }
      };
    }

    elInstantModal.classList.remove("hidden");
  }

  function closeInstantBlockModal() {
    elInstantModal.classList.add("hidden");
  }

  if (btnTopBlockNow) {
    btnTopBlockNow.addEventListener("click", () => openInstantBlockModal(null));
  }
  if (btnInstantModalClose) {
    btnInstantModalClose.addEventListener("click", closeInstantBlockModal);
  }
  if (btnInstantCancel) {
    btnInstantCancel.addEventListener("click", closeInstantBlockModal);
  }

  instantBlockForm.addEventListener("submit", (e) => {
    e.preventDefault();
    let target = "";
    if (activeInstantTargetDomain) {
      target = activeInstantTargetDomain;
    } else if (instantDomainSelect.value === "__custom__" || instantDomainInput.value) {
      target = instantDomainInput.value.trim().toLowerCase();
    } else {
      target = instantDomainSelect.value;
    }

    target = normalizeDomain(target);
    if (!target) return;
    if (isInternalOrSystemTarget(target)) {
      alert("Cannot restrict FocusGuard dashboard or browser system pages.");
      return;
    }

    const allowPause = document.querySelector('input[name="instant-allow-pause"]:checked').value === "true";

    btnInstantConfirm.disabled = true;
    btnInstantConfirm.textContent = "Locking...";

    chrome.runtime.sendMessage({
      action: "startTimedBlock",
      domain: target,
      durationMinutes: selectedInstantDuration,
      allowPause: allowPause
    }, () => {
      btnInstantConfirm.disabled = false;
      btnInstantConfirm.textContent = "🔒 Block Immediately";
      closeInstantBlockModal();
      loadData();
    });
  });

  // Dynamic form visibility
  formBlockMode.addEventListener("change", () => {
    const mode = formBlockMode.value;
    groupTimedBlock.classList.toggle("hidden", mode !== "timed");
    groupScheduleBlock.classList.toggle("hidden", mode !== "schedule");
  });

  document.querySelectorAll('input[name="form-allow-pause"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      const isAllowed = document.querySelector('input[name="form-allow-pause"]:checked').value === "true";
      groupMaxPauses.classList.toggle("hidden", !isAllowed);
    });
  });

  // Modal open/close
  function openModal(rule = null) {
    ruleForm.reset();
    if (rule) {
      elModalTitle.textContent = `Edit Rule: ${rule.domain}`;
      formRuleId.value = rule.id;
      formDomain.value = rule.domain;
      formDomain.disabled = true; // Don't change domain on edit
      formHourlyLimit.value = rule.hourlyLimitMinutes || 0;
      formDailyLimit.value = rule.dailyLimitMinutes || 0;
      formBlockMode.value = rule.blockMode || "limit_only";
      
      const pauseVal = rule.allowPause ? "true" : "false";
      const radio = document.querySelector(`input[name="form-allow-pause"][value="${pauseVal}"]`);
      if (radio) radio.checked = true;
      formMaxPauses.value = rule.maxPausesPerDay !== undefined ? rule.maxPausesPerDay : 3;

      if (rule.schedule) {
        formScheduleStart.value = rule.schedule.startTime || "09:00";
        formScheduleEnd.value = rule.schedule.endTime || "17:00";
      }
    } else {
      elModalTitle.textContent = "Configure Website Rule";
      formRuleId.value = "";
      formDomain.disabled = false;
      formDomain.value = "";
      formHourlyLimit.value = 0;
      formDailyLimit.value = 0;
      formBlockMode.value = "limit_only";
      document.querySelector('input[name="form-allow-pause"][value="true"]').checked = true;
      formMaxPauses.value = 3;
    }

    formBlockMode.dispatchEvent(new Event("change"));
    document.querySelector('input[name="form-allow-pause"]:checked').dispatchEvent(new Event("change"));
    elModal.classList.remove("hidden");
  }

  function closeModal() {
    elModal.classList.add("hidden");
  }

  btnAddRule.addEventListener("click", () => openModal(null));
  if (btnEmptyAdd) btnEmptyAdd.addEventListener("click", () => openModal(null));
  btnModalClose.addEventListener("click", closeModal);
  btnModalCancel.addEventListener("click", closeModal);

  // Form Save Rule
  ruleForm.addEventListener("submit", (e) => {
    e.preventDefault();

    let domain = normalizeDomain(formDomain.value);
    if (!domain) return;
    if (isInternalOrSystemTarget(domain)) {
      alert("Cannot restrict FocusGuard dashboard or browser system pages.");
      return;
    }

    const isEdit = Boolean(formRuleId.value);
    const hourlyLimit = parseInt(formHourlyLimit.value, 10) || 0;
    const dailyLimit = parseInt(formDailyLimit.value, 10) || 0;
    const blockMode = formBlockMode.value;
    const allowPause = document.querySelector('input[name="form-allow-pause"]:checked').value === "true";
    const maxPauses = parseInt(formMaxPauses.value, 10) || 0;

    let timedBlockUntil = null;
    if (blockMode === "timed") {
      const durationVal = formTimedDuration.value;
      if (durationVal === "until_tomorrow") {
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        tomorrow.setHours(8, 0, 0, 0);
        timedBlockUntil = tomorrow.getTime();
      } else {
        const mins = parseInt(durationVal, 10);
        timedBlockUntil = Date.now() + (mins * 60 * 1000);
      }
    }

    let schedule = null;
    if (blockMode === "schedule") {
      schedule = {
        days: [1, 2, 3, 4, 5], // Monday through Friday
        startTime: formScheduleStart.value || "09:00",
        endTime: formScheduleEnd.value || "17:00"
      };
    }

    if (isEdit) {
      const idx = loadedRules.findIndex((r) => r.id === formRuleId.value);
      if (idx !== -1) {
        loadedRules[idx].hourlyLimitMinutes = hourlyLimit;
        loadedRules[idx].dailyLimitMinutes = dailyLimit;
        loadedRules[idx].blockMode = blockMode;
        loadedRules[idx].timedBlockUntil = timedBlockUntil;
        loadedRules[idx].schedule = schedule;
        loadedRules[idx].allowPause = allowPause;
        loadedRules[idx].maxPausesPerDay = maxPauses;
      }
    } else {
      // Check existing
      if (loadedRules.some((r) => r.domain === domain)) {
        alert(`A rule for "${domain}" already exists.`);
        return;
      }
      const newRule = {
        id: "rule_" + Date.now(),
        domain,
        enabled: true,
        hourlyLimitMinutes: hourlyLimit,
        dailyLimitMinutes: dailyLimit,
        blockMode,
        timedBlockUntil,
        schedule,
        allowPause,
        maxPausesPerDay: maxPauses,
        createdAt: Date.now()
      };
      loadedRules.push(newRule);
    }

    // Save to background
    saveRulesToBackground(() => {
      closeModal();
      loadData();
    });
  });

  // Delete Rule (With Strict Mode Protection - Zero Bypass)
  function deleteRule(ruleId) {
    const rule = loadedRules.find((r) => r.id === ruleId);
    if (!rule) return;

    // Strict mode lock: absolutely zero bypass allowed
    const isStrictMode = !rule.allowPause;
    const isTimedActive = (rule.blockMode === "timed" && rule.timedBlockUntil && rule.timedBlockUntil > Date.now()) || (rule.blockMode === "permanent");

    if (isStrictMode && loadedSettings.strictModeLock && isTimedActive) {
      alert(`🔒 STRICT LOCK ACTIVE: ${rule.domain} is currently locked under Strict Mode.\n\nDeleting rules while an active Strict block is running is completely forbidden until the timer expires.`);
      return;
    }

    if (!confirm(`Are you sure you want to remove the rule for ${rule.domain}?`)) {
      return;
    }

    loadedRules = loadedRules.filter((r) => r.id !== ruleId);
    saveRulesToBackground(() => {
      loadData();
    });
  }

  // Toggle Rule Enable/Disable (With Strict Mode Protection)
  function toggleRule(ruleId) {
    const rule = loadedRules.find((r) => r.id === ruleId);
    if (!rule) return;

    const isStrictMode = !rule.allowPause;
    const isTimedActive = (rule.blockMode === "timed" && rule.timedBlockUntil && rule.timedBlockUntil > Date.now()) || (rule.blockMode === "permanent");

    if (isStrictMode && loadedSettings.strictModeLock && isTimedActive && rule.enabled) {
      alert(`🔒 STRICT LOCK ACTIVE: ${rule.domain} is currently locked under Strict Mode.\n\nDisabling rules while an active Strict block is running is completely forbidden until the timer expires.`);
      return;
    }

    rule.enabled = !rule.enabled;
    saveRulesToBackground(() => {
      loadData();
    });
  }

  function appendMutedOrTextCell(hasValue, text) {
    const td = document.createElement("td");
    if (hasValue) {
      td.textContent = text;
    } else {
      const muted = document.createElement("span");
      muted.className = "text-muted";
      muted.textContent = "None";
      td.appendChild(muted);
    }
    return td;
  }

  function makeActionButton(className, label, options) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = label;
    if (options && options.title) button.title = options.title;
    if (options && options.dataset) {
      Object.keys(options.dataset).forEach((key) => {
        button.dataset[key] = options.dataset[key];
      });
    }
    if (options && options.disabled) {
      button.disabled = true;
      button.style.opacity = options.opacity || "0.4";
      button.style.cursor = "not-allowed";
    }
    if (options && options.style) {
      Object.assign(button.style, options.style);
    }
    return button;
  }

  // Render Rules Table
  function renderRules() {
    elRulesTableBody.replaceChildren();
    elStatTotalRules.textContent = String(loadedRules.length);

    const strictCount = loadedRules.filter((r) => !r.allowPause).length;
    elStatStrictRules.textContent = String(strictCount);

    // Calculate total time today
    let totalSec = 0;
    Object.values(loadedUsage).forEach((u) => {
      totalSec += (u.totalSeconds || 0);
    });
    elStatTodayTime.textContent = `${Math.floor(totalSec / 60)}m`;

    if (loadedRules.length === 0) {
      elNoRulesMessage.classList.remove("hidden");
      return;
    }
    elNoRulesMessage.classList.add("hidden");

    loadedRules.forEach((rule) => {
      const tr = document.createElement("tr");

      const isTimedBlockActive = rule.blockMode === "timed" && rule.timedBlockUntil && rule.timedBlockUntil > Date.now();
      const isPermanentBlock = rule.blockMode === "permanent";
      const isCurrentlyBlocked = isTimedBlockActive || isPermanentBlock;

      const blockTypeCell = document.createElement("td");
      if (rule.blockMode === "permanent") {
        const label = document.createElement("span");
        label.style.color = "#F87171";
        label.style.fontWeight = "600";
        label.textContent = "Permanent Block";
        blockTypeCell.appendChild(label);
      } else if (rule.blockMode === "timed") {
        if (isTimedBlockActive) {
          const untilStr = new Date(rule.timedBlockUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
          const label = document.createElement("span");
          label.style.color = "#F87171";
          label.style.fontWeight = "600";
          label.textContent = `Timed Block (until ${untilStr})`;
          blockTypeCell.appendChild(label);
        } else {
          blockTypeCell.textContent = "Timed Block (Expired)";
        }
      } else if (rule.blockMode === "schedule" && rule.schedule) {
        blockTypeCell.textContent = `Schedule (${rule.schedule.startTime} - ${rule.schedule.endTime})`;
      } else {
        blockTypeCell.textContent = "Limits Only";
      }

      const pauseCell = document.createElement("td");
      if (rule.allowPause) {
        pauseCell.appendChild(makeActionButton(
          "badge-flexible btn-toggle-hard-block",
          "⏸ Flexible (Click to Lock)",
          {
            title: "Click to lock this site into Hard Block (Strict Mode)",
            dataset: { domain: rule.domain }
          }
        ));
      } else {
        const strict = document.createElement("span");
        strict.className = "badge-strict";
        strict.textContent = "🔒 Strict Mode (No Pause)";
        pauseCell.appendChild(strict);
      }

      const statusCell = document.createElement("td");
      const status = document.createElement("span");
      if (isCurrentlyBlocked) {
        status.className = "badge-status-blocked";
        if (isPermanentBlock) {
          status.textContent = "🔒 Blocked (Permanent)";
        } else {
          const remMin = Math.max(1, Math.ceil((rule.timedBlockUntil - Date.now()) / 60000));
          status.textContent = `🔒 Blocked (${remMin}m left)`;
        }
      } else if (rule.enabled) {
        status.className = "badge-status-on";
        status.textContent = "● Active";
      } else {
        status.className = "badge-status-off";
        status.textContent = "○ Disabled";
      }
      statusCell.appendChild(status);

      const isRowStrictLocked = isCurrentlyBlocked && !rule.allowPause && loadedSettings.strictModeLock;
      const actions = document.createElement("div");
      actions.className = "flex-gap";
      actions.style.justifyContent = "flex-end";

      if (isCurrentlyBlocked) {
        if (isRowStrictLocked) {
          actions.appendChild(makeActionButton("btn btn-secondary btn-sm", "🔒 Locked", {
            disabled: true,
            opacity: "0.6",
            title: "Strict Mode: Unblocking is disabled until timer expires",
            style: { borderColor: "rgba(244, 63, 94, 0.4)", color: "#FDA4AF" }
          }));
        } else {
          actions.appendChild(makeActionButton("btn btn-unblock btn-sm btn-unblock-row", "🔓 Unblock", {
            dataset: { domain: rule.domain }
          }));
        }
      } else {
        actions.appendChild(makeActionButton("btn btn-block-action btn-sm btn-block-now-row", "🔒 Block Now", {
          dataset: { domain: rule.domain }
        }));
      }

      if (isRowStrictLocked) {
        actions.appendChild(makeActionButton("btn btn-secondary btn-sm", "Edit", {
          disabled: true,
          title: "Locked under Strict Mode"
        }));
        actions.appendChild(makeActionButton("btn btn-secondary btn-sm", "Disable", {
          disabled: true,
          title: "Locked under Strict Mode"
        }));
        actions.appendChild(makeActionButton("btn btn-secondary btn-sm", "Delete", {
          disabled: true,
          title: "Locked under Strict Mode"
        }));
      } else {
        actions.appendChild(makeActionButton("btn btn-secondary btn-sm btn-edit", "Edit", {
          dataset: { id: rule.id }
        }));
        actions.appendChild(makeActionButton(
          "btn btn-secondary btn-sm btn-toggle",
          rule.enabled ? "Disable" : "Enable",
          { dataset: { id: rule.id } }
        ));
        actions.appendChild(makeActionButton("btn btn-danger btn-sm btn-delete", "Delete", {
          dataset: { id: rule.id }
        }));
      }

      const domainCell = document.createElement("td");
      const domainWrap = document.createElement("div");
      domainWrap.className = "rule-domain-cell";
      const domainLabel = document.createElement("span");
      domainLabel.textContent = rule.domain || "";
      domainWrap.appendChild(domainLabel);
      domainCell.appendChild(domainWrap);

      const actionsCell = document.createElement("td");
      actionsCell.style.textAlign = "right";
      actionsCell.appendChild(actions);

      tr.append(
        domainCell,
        appendMutedOrTextCell(rule.hourlyLimitMinutes > 0, `${rule.hourlyLimitMinutes} min / hr`),
        appendMutedOrTextCell(rule.dailyLimitMinutes > 0, `${rule.dailyLimitMinutes} min / day`),
        blockTypeCell,
        pauseCell,
        statusCell,
        actionsCell
      );

      elRulesTableBody.appendChild(tr);
    });

    // Wire up row buttons
    document.querySelectorAll(".btn-toggle-hard-block").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dom = btn.dataset.domain;
        if (confirm(`🔒 Convert ${dom} to Hard Block (Strict Mode)?\n\nPausing and breaks will be completely disabled until the block timer expires.`)) {
          chrome.runtime.sendMessage({ action: "convertToHardBlock", domain: dom }, () => {
            loadData();
          });
        }
      });
    });

    document.querySelectorAll(".btn-block-now-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        openInstantBlockModal(btn.dataset.domain);
      });
    });

    document.querySelectorAll(".btn-unblock-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        handleUnblockDomain(btn.dataset.domain);
      });
    });

    document.querySelectorAll(".btn-edit").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rule = loadedRules.find((r) => r.id === btn.dataset.id);
        if (rule) openModal(rule);
      });
    });

    document.querySelectorAll(".btn-toggle").forEach((btn) => {
      btn.addEventListener("click", () => {
        toggleRule(btn.dataset.id);
      });
    });

    document.querySelectorAll(".btn-delete").forEach((btn) => {
      btn.addEventListener("click", () => {
        deleteRule(btn.dataset.id);
      });
    });
  }

  // Handle Unblocking a domain
  function handleUnblockDomain(domain) {
    const rule = loadedRules.find((r) => r.domain === domain);
    if (!rule) return;

    // Strict Mode check: Zero bypass allowed
    const isStrictMode = !rule.allowPause;
    const isTimedActive = (rule.blockMode === "timed" && rule.timedBlockUntil && rule.timedBlockUntil > Date.now()) || (rule.blockMode === "permanent");

    if (isStrictMode && loadedSettings.strictModeLock && isTimedActive) {
      alert(`🔒 STRICT LOCK ACTIVE: ${domain} is strictly locked under Strict Mode.\n\nUnblocking is completely forbidden until the timer expires. Zero bypasses are allowed.`);
      return;
    }

    if (!confirm(`Are you sure you want to unblock ${domain}?`)) {
      return;
    }

    chrome.runtime.sendMessage({
      action: "unblockDomain",
      domain: domain
    }, () => {
      loadData();
    });
  }

  // Render Analytics Tab
  function renderAnalytics() {
    const container = document.getElementById("analytics-bars");
    container.replaceChildren();

    const entries = Object.entries(loadedUsage);
    if (entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "text-muted text-sm";
      empty.style.textAlign = "center";
      empty.style.padding = "30px";
      empty.textContent = "No browsing activity recorded today yet.";
      container.appendChild(empty);
      return;
    }

    // Sort by seconds descending
    entries.sort((a, b) => (b[1].totalSeconds || 0) - (a[1].totalSeconds || 0));

    const maxSeconds = entries[0][1].totalSeconds || 1;

    entries.forEach(([domain, data]) => {
      const sec = data.totalSeconds || 0;
      const mins = Math.floor(sec / 60);
      const pct = Math.max(5, Math.round((sec / maxSeconds) * 100));

      const item = document.createElement("div");
      item.className = "analytics-bar-item";
      const header = document.createElement("div");
      header.className = "analytics-bar-header";
      const domainEl = document.createElement("span");
      domainEl.className = "analytics-domain";
      domainEl.textContent = domain;
      const timeEl = document.createElement("span");
      timeEl.className = "analytics-time";
      timeEl.textContent = `${mins} min active`;
      header.append(domainEl, timeEl);
      const track = document.createElement("div");
      track.className = "analytics-progress-bg";
      const fill = document.createElement("div");
      fill.className = "analytics-progress-fill";
      fill.style.width = `${pct}%`;
      track.appendChild(fill);
      item.append(header, track);
      container.appendChild(item);
    });
  }

  // Strict Mode & Security settings
  const checkStrictLock = document.getElementById("setting-strict-lock");
  const checkWarnings = document.getElementById("setting-warnings");
  const btnSaveSettings = document.getElementById("btn-save-settings");

  btnSaveSettings.addEventListener("click", () => {
    loadedSettings.strictModeLock = checkStrictLock.checked;
    loadedSettings.warningMinutes = checkWarnings.checked ? 2 : 0;

    chrome.runtime.sendMessage({
      action: "saveSettings",
      settings: loadedSettings
    }, (res) => {
      const err = (res && res.error) || (chrome.runtime.lastError && chrome.runtime.lastError.message);
      if (err) {
        alert(`🔒 ${err}`);
        loadData();
        return;
      }
      alert("Settings saved successfully.");
    });
  });

  // Backup & Restore
  const btnExportJson = document.getElementById("btn-export-json");
  const fileImportJson = document.getElementById("file-import-json");

  btnExportJson.addEventListener("click", () => {
    const exportData = {
      version: "1.0.0",
      exportDate: new Date().toISOString(),
      rules: loadedRules,
      settings: loadedSettings
    };
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `focusguard_backup_${new Date().toISOString().split("T")[0]}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  fileImportJson.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const imported = JSON.parse(event.target.result);
        if (imported.rules && Array.isArray(imported.rules)) {
          loadedRules = imported.rules;
          saveRulesToBackground((err) => {
            if (!err) alert(`Successfully restored ${loadedRules.length} rules!`);
            loadData();
          });
        } else {
          alert("Invalid backup file format.");
        }
      } catch (err) {
        alert("Error parsing JSON file: " + err.message);
      }
    };
    reader.readAsText(file);
  });

  // Initial Load
  function loadData() {
    chrome.runtime.sendMessage({ action: "getOptionsData" }, (res) => {
      if (chrome.runtime.lastError || !res) return;

      loadedRules = res.rules || [];
      loadedSettings = res.settings || {};
      loadedUsage = res.todayUsage || {};

      checkStrictLock.checked = loadedSettings.strictModeLock !== false;
      checkWarnings.checked = (loadedSettings.warningMinutes || 0) > 0;

      renderRules();
    });
  }

  loadData();
});
