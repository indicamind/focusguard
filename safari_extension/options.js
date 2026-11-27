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

  // Helper: Detect internal extension/browser system pages
  function isInternalOrSystemTarget(urlOrDomain) {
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
    try {
      const extBase = chrome.runtime.getURL("");
      if (extBase) {
        const extHost = new URL(extBase).hostname.toLowerCase();
        if (extHost && (s === extHost || s.includes(extHost))) return true;
      }
    } catch (e) {}
    return false;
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

      instantDomainSelect.innerHTML = "";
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
    chrome.runtime.sendMessage({ action: "saveRules", rules: loadedRules }, () => {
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
    chrome.runtime.sendMessage({ action: "saveRules", rules: loadedRules }, () => {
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
    chrome.runtime.sendMessage({ action: "saveRules", rules: loadedRules }, () => {
      loadData();
    });
  }

  // Render Rules Table
  function renderRules() {
    elRulesTableBody.innerHTML = "";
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

      // Format Block Type
      let blockTypeText = "Limits Only";
      if (rule.blockMode === "permanent") {
        blockTypeText = `<span style="color: #F87171; font-weight: 600;">Permanent Block</span>`;
      } else if (rule.blockMode === "timed") {
        if (isTimedBlockActive) {
          const untilStr = new Date(rule.timedBlockUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          blockTypeText = `<span style="color: #F87171; font-weight: 600;">Timed Block (until ${untilStr})</span>`;
        } else {
          blockTypeText = "Timed Block (Expired)";
        }
      } else if (rule.blockMode === "schedule" && rule.schedule) {
        blockTypeText = `Schedule (${rule.schedule.startTime} - ${rule.schedule.endTime})`;
      }

      // Format Pause Setting
      const pauseSettingHtml = rule.allowPause
        ? `<button class="badge-flexible btn-toggle-hard-block" data-domain="${rule.domain}" title="Click to lock this site into Hard Block (Strict Mode)">⏸ Flexible (Click to Lock)</button>`
        : `<span class="badge-strict">🔒 Strict Mode (No Pause)</span>`;

      // Status
      let statusHtml = "";
      if (isCurrentlyBlocked) {
        if (isPermanentBlock) {
          statusHtml = `<span class="badge-status-blocked">🔒 Blocked (Permanent)</span>`;
        } else {
          const remMin = Math.max(1, Math.ceil((rule.timedBlockUntil - Date.now()) / 60000));
          statusHtml = `<span class="badge-status-blocked">🔒 Blocked (${remMin}m left)</span>`;
        }
      } else if (rule.enabled) {
        statusHtml = `<span class="badge-status-on">● Active</span>`;
      } else {
        statusHtml = `<span class="badge-status-off">○ Disabled</span>`;
      }

      // Check if row is strictly locked
      const isRowStrictLocked = isCurrentlyBlocked && !rule.allowPause && loadedSettings.strictModeLock;

      // Action Button: Block Now vs Unblock vs Locked
      let blockBtnHtml = "";
      if (isCurrentlyBlocked) {
        if (isRowStrictLocked) {
          blockBtnHtml = `<button class="btn btn-secondary btn-sm" disabled style="opacity: 0.6; cursor: not-allowed; border-color: rgba(244, 63, 94, 0.4); color: #FDA4AF;" title="Strict Mode: Unblocking is disabled until timer expires">🔒 Locked</button>`;
        } else {
          blockBtnHtml = `<button class="btn btn-unblock btn-sm btn-unblock-row" data-domain="${rule.domain}">🔓 Unblock</button>`;
        }
      } else {
        blockBtnHtml = `<button class="btn btn-block-action btn-sm btn-block-now-row" data-domain="${rule.domain}">🔒 Block Now</button>`;
      }

      // Other actions: disabled if row is strictly locked
      const editBtnHtml = isRowStrictLocked
        ? `<button class="btn btn-secondary btn-sm" disabled style="opacity: 0.4; cursor: not-allowed;" title="Locked under Strict Mode">Edit</button>`
        : `<button class="btn btn-secondary btn-sm btn-edit" data-id="${rule.id}">Edit</button>`;

      const toggleBtnHtml = isRowStrictLocked
        ? `<button class="btn btn-secondary btn-sm" disabled style="opacity: 0.4; cursor: not-allowed;" title="Locked under Strict Mode">Disable</button>`
        : `<button class="btn btn-secondary btn-sm btn-toggle" data-id="${rule.id}">${rule.enabled ? 'Disable' : 'Enable'}</button>`;

      const deleteBtnHtml = isRowStrictLocked
        ? `<button class="btn btn-secondary btn-sm" disabled style="opacity: 0.4; cursor: not-allowed;" title="Locked under Strict Mode">Delete</button>`
        : `<button class="btn btn-danger btn-sm btn-delete" data-id="${rule.id}">Delete</button>`;

      tr.innerHTML = `
        <td>
          <div class="rule-domain-cell">
            <span>${rule.domain}</span>
          </div>
        </td>
        <td>${rule.hourlyLimitMinutes > 0 ? `${rule.hourlyLimitMinutes} min / hr` : '<span class="text-muted">None</span>'}</td>
        <td>${rule.dailyLimitMinutes > 0 ? `${rule.dailyLimitMinutes} min / day` : '<span class="text-muted">None</span>'}</td>
        <td>${blockTypeText}</td>
        <td>${pauseSettingHtml}</td>
        <td>${statusHtml}</td>
        <td style="text-align: right;">
          <div class="flex-gap" style="justify-content: flex-end;">
            ${blockBtnHtml}
            ${editBtnHtml}
            ${toggleBtnHtml}
            ${deleteBtnHtml}
          </div>
        </td>
      `;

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
    container.innerHTML = "";

    const entries = Object.entries(loadedUsage);
    if (entries.length === 0) {
      container.innerHTML = '<div class="text-muted text-sm" style="text-align: center; padding: 30px;">No browsing activity recorded today yet.</div>';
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
      item.innerHTML = `
        <div class="analytics-bar-header">
          <span class="analytics-domain">${domain}</span>
          <span class="analytics-time">${mins} min active</span>
        </div>
        <div class="analytics-progress-bg">
          <div class="analytics-progress-fill" style="width: ${pct}%;"></div>
        </div>
      `;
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
    }, () => {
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
          chrome.runtime.sendMessage({ action: "saveRules", rules: loadedRules }, () => {
            alert(`Successfully restored ${loadedRules.length} rules!`);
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
