/**
 * FocusGuard - Background Service Worker
 * Safari Web Extension (Manifest V3)
 *
 * Handles:
 * - Domain matching and normalization
 * - Rule evaluation (Hourly limit, Daily limit, Timed complete block, Scheduled block)
 * - Pause management (Flexible vs Strict Unpausable mode)
 * - Time tracking heartbeat and storage persistence
 * - Tab redirection and alarms
 */

// Default configuration
const DEFAULT_SETTINGS = {
  strictModeLock: true,       // Prevent deleting active rules during an active block
  warningMinutes: 2,          // Alert when X minutes remaining
  soundEnabled: true,         // Play audio alert
  emergencyPhrase: "I choose to break my focus and accept the distraction",
};

// In-memory cache for fast lookups (kept in sync with chrome.storage.local)
let cachedRules = [];
let cachedSettings = { ...DEFAULT_SETTINGS };

// Clean and normalize hostname: "https://www.youtube.com/watch?v=1" -> "youtube.com"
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
    // Strip leading "www." (preserving distinct subdomains like "music.")
    if (hostname.startsWith("www.") && hostname.length > 4) {
      hostname = hostname.substring(4);
    }
    // Strip leading "m." if it is a mobile alias of a domain (e.g. m.youtube.com -> youtube.com)
    // but keep distinct subdomains like music.youtube.com
    if (hostname.startsWith("m.") && hostname.split(".").length > 2) {
      hostname = hostname.substring(2);
    }
    // Strip port if present
    if (hostname.includes(":")) hostname = hostname.split(":")[0];
    return hostname;
  } catch (e) {
    return urlOrDomain.toLowerCase().trim();
  }
}

// Check if a target URL or domain is an internal extension page, UUID host, or browser system page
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

  const norm = normalizeDomain(s);
  // Match Safari extension UUID format (8-4-4-4-12 hex characters)
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (uuidPattern.test(norm) || uuidPattern.test(s)) {
    return true;
  }

  try {
    const extBase = chrome.runtime.getURL("");
    if (extBase) {
      const extHost = new URL(extBase).hostname.toLowerCase();
      if (extHost && (norm === extHost || s.includes(extHost))) return true;
    }
  } catch (e) {}

  return false;
}

// Check if a target URL/domain matches a rule's domain
// Subdomains are treated as separate websites (e.g. music.youtube.com !== youtube.com)
// Supports explicit wildcard rules (e.g. *.youtube.com matches all subdomains)
function matchesRuleDomain(targetDomain, ruleDomain) {
  if (isInternalOrSystemTarget(targetDomain) || isInternalOrSystemTarget(ruleDomain)) {
    return false;
  }
  const normTarget = normalizeDomain(targetDomain);
  const normRule = normalizeDomain(ruleDomain);
  if (!normTarget || !normRule) return false;

  // Exact domain match (e.g. "youtube.com" === "youtube.com", "music.youtube.com" === "music.youtube.com")
  if (normTarget === normRule) return true;

  // Explicit wildcard match only (e.g. "*.youtube.com" matches "music.youtube.com" and "youtube.com")
  if (normRule.startsWith("*.")) {
    const rootDomain = normRule.slice(2);
    if (normTarget === rootDomain || normTarget.endsWith("." + rootDomain)) {
      return true;
    }
  }

  return false;
}

// Get standard date keys
function getDateKey(d = new Date()) {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getCurrentHour(d = new Date()) {
  return String(d.getHours());
}

// Storage synchronization promise to prevent race conditions on service worker wakeup
let storageInitPromise = null;

function ensureStorageLoaded() {
  if (!storageInitPromise) {
    storageInitPromise = initStorage();
  }
  return storageInitPromise;
}

// Load data from storage on startup
async function initStorage() {
  try {
    const data = await chrome.storage.local.get(["rules", "settings"]);
    if (data.rules && Array.isArray(data.rules)) {
      cachedRules = data.rules.filter(r => !isInternalOrSystemTarget(r.domain));
    } else {
      // Initial sample rules so the user immediately has a great experience
      cachedRules = [
        {
          id: "sample_youtube",
          domain: "youtube.com",
          enabled: true,
          hourlyLimitMinutes: 15,
          dailyLimitMinutes: 45,
          blockMode: "limit_only", // 'limit_only' | 'timed' | 'schedule' | 'permanent'
          allowPause: true,        // User can pause for 5 mins
          maxPausesPerDay: 3,
          createdAt: Date.now()
        },
        {
          id: "sample_reddit",
          domain: "reddit.com",
          enabled: true,
          hourlyLimitMinutes: 10,
          dailyLimitMinutes: 30,
          blockMode: "limit_only",
          allowPause: false,       // Strict mode: NO PAUSE allowed
          createdAt: Date.now()
        }
      ];
      await chrome.storage.local.set({ rules: cachedRules });
    }

    if (data.settings) {
      cachedSettings = { ...DEFAULT_SETTINGS, ...data.settings };
    } else {
      await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
    }
  } catch (err) {
    console.error("FocusGuard initStorage error:", err);
  }
  return { rules: cachedRules, settings: cachedSettings };
}

// Find rule matching domain (exact match first, then wildcard if any)
function findRuleForDomain(domain) {
  const norm = normalizeDomain(domain);
  if (!norm) return null;
  const exact = cachedRules.find(r => r.enabled && normalizeDomain(r.domain) === norm);
  if (exact) return exact;
  return cachedRules.find(r => r.enabled && matchesRuleDomain(norm, r.domain));
}

// Get time usage for a domain today and in the current hour
async function getDomainUsage(domain) {
  const norm = normalizeDomain(domain);
  const dateKey = getDateKey();
  const hourKey = getCurrentHour();

  const storeKey = `usage_${dateKey}`;
  const data = await chrome.storage.local.get(storeKey);
  const dayData = data[storeKey] || {};
  const domainData = dayData[norm] || { totalSeconds: 0, hours: {}, pausesUsed: 0 };

  const totalDaySeconds = domainData.totalSeconds || 0;
  const totalHourSeconds = (domainData.hours && domainData.hours[hourKey]) || 0;
  const pausesUsedToday = domainData.pausesUsed || 0;

  return {
    daySeconds: totalDaySeconds,
    hourSeconds: totalHourSeconds,
    pausesUsedToday
  };
}

// Check if currently within a scheduled block window
function isWithinSchedule(schedule) {
  if (!schedule || !schedule.days || !schedule.startTime || !schedule.endTime) {
    return false;
  }
  const now = new Date();
  const day = now.getDay(); // 0 is Sunday, 1 is Monday
  if (!schedule.days.includes(day)) return false;

  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const [sHour, sMin] = schedule.startTime.split(":").map(Number);
  const [eHour, eMin] = schedule.endTime.split(":").map(Number);
  const startMinutes = sHour * 60 + sMin;
  const endMinutes = eHour * 60 + eMin;

  if (startMinutes <= endMinutes) {
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  } else {
    // Overnight schedule (e.g. 22:00 to 06:00)
    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
  }
}

/**
 * Main Evaluation Engine:
 * Evaluates whether a domain should currently be blocked or allowed.
 * Returns comprehensive status object.
 */
async function evaluateDomainStatus(targetUrlOrDomain) {
  if (isInternalOrSystemTarget(targetUrlOrDomain)) {
    const isDashboard = targetUrlOrDomain && targetUrlOrDomain.toLowerCase().includes("options.html");
    const isBlock = targetUrlOrDomain && targetUrlOrDomain.toLowerCase().includes("block.html");
    return {
      monitored: false,
      blocked: false,
      isInternal: true,
      domain: isDashboard
        ? "FocusGuard Dashboard"
        : isBlock
        ? "FocusGuard Block Screen"
        : "Browser System Page"
    };
  }

  const domain = normalizeDomain(targetUrlOrDomain);
  if (!domain || isInternalOrSystemTarget(domain)) {
    return { monitored: false, blocked: false, isInternal: true, domain: "Browser System Page" };
  }

  const rule = findRuleForDomain(domain);
  if (!rule) {
    return { monitored: false, blocked: false, domain };
  }

  const now = Date.now();
  const usage = await getDomainUsage(domain);

  // 1. Check Active Pause
  if (rule.pauseUntil && rule.pauseUntil > now) {
    const pauseRemainingSeconds = Math.ceil((rule.pauseUntil - now) / 1000);
    return {
      monitored: true,
      blocked: false,
      paused: true,
      pauseRemainingSeconds,
      allowPause: rule.allowPause,
      rule,
      usage,
      domain
    };
  }

  // 2. Check Permanent Complete Block
  if (rule.blockMode === "permanent") {
    return {
      monitored: true,
      blocked: true,
      reason: "permanent_block",
      reasonText: "This website is completely blocked by FocusGuard.",
      allowPause: rule.allowPause,
      canPause: rule.allowPause,
      rule,
      domain
    };
  }

  // 3. Check Timed Complete Block (e.g. Focus Session until X time)
  if (rule.blockMode === "timed" && rule.timedBlockUntil && rule.timedBlockUntil > now) {
    const remainingMs = rule.timedBlockUntil - now;
    const remainingSec = Math.ceil(remainingMs / 1000);
    const unblockTimeStr = new Date(rule.timedBlockUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return {
      monitored: true,
      blocked: true,
      reason: "timed_block",
      reasonText: `Focus block active until ${unblockTimeStr}`,
      unblockTimestamp: rule.timedBlockUntil,
      remainingSeconds: remainingSec,
      allowPause: rule.allowPause,
      canPause: rule.allowPause,
      rule,
      domain
    };
  }

  // 4. Check Scheduled Block (e.g. Mon-Fri 09:00 - 17:00)
  if (rule.blockMode === "schedule" && isWithinSchedule(rule.schedule)) {
    return {
      monitored: true,
      blocked: true,
      reason: "schedule_block",
      reasonText: `Scheduled block active (${rule.schedule.startTime} - ${rule.schedule.endTime})`,
      allowPause: rule.allowPause,
      canPause: rule.allowPause,
      rule,
      domain
    };
  }

  // 5. Check Hourly Time Limit
  if (rule.hourlyLimitMinutes && rule.hourlyLimitMinutes > 0) {
    const limitSec = rule.hourlyLimitMinutes * 60;
    if (usage.hourSeconds >= limitSec) {
      // Calculate seconds remaining until next hour
      const nextHour = new Date();
      nextHour.setHours(nextHour.getHours() + 1, 0, 0, 0);
      const resetRemainingSec = Math.ceil((nextHour.getTime() - now) / 1000);

      return {
        monitored: true,
        blocked: true,
        reason: "hourly_limit",
        reasonText: `Hourly limit of ${rule.hourlyLimitMinutes} minutes reached.`,
        resetTimestamp: nextHour.getTime(),
        remainingSeconds: resetRemainingSec,
        allowPause: rule.allowPause,
        canPause: rule.allowPause && (!rule.maxPausesPerDay || usage.pausesUsedToday < rule.maxPausesPerDay),
        rule,
        usage,
        domain
      };
    }
  }

  // 6. Check Daily Time Limit
  if (rule.dailyLimitMinutes && rule.dailyLimitMinutes > 0) {
    const limitSec = rule.dailyLimitMinutes * 60;
    if (usage.daySeconds >= limitSec) {
      // Calculate seconds remaining until midnight
      const midnight = new Date();
      midnight.setHours(24, 0, 0, 0);
      const resetRemainingSec = Math.ceil((midnight.getTime() - now) / 1000);

      return {
        monitored: true,
        blocked: true,
        reason: "daily_limit",
        reasonText: `Daily limit of ${rule.dailyLimitMinutes} minutes reached.`,
        resetTimestamp: midnight.getTime(),
        remainingSeconds: resetRemainingSec,
        allowPause: rule.allowPause,
        canPause: rule.allowPause && (!rule.maxPausesPerDay || usage.pausesUsedToday < rule.maxPausesPerDay),
        rule,
        usage,
        domain
      };
    }
  }

  // Monitored and within allowed limits
  const hourlyRemainingSec = rule.hourlyLimitMinutes > 0 
    ? Math.max(0, (rule.hourlyLimitMinutes * 60) - usage.hourSeconds) 
    : null;
  const dailyRemainingSec = rule.dailyLimitMinutes > 0 
    ? Math.max(0, (rule.dailyLimitMinutes * 60) - usage.daySeconds) 
    : null;

  return {
    monitored: true,
    blocked: false,
    paused: false,
    allowPause: rule.allowPause,
    rule,
    usage,
    hourlyRemainingSec,
    dailyRemainingSec,
    domain
  };
}

// Generate the URL to redirect to when blocked
function getBlockPageUrl(domain, reason, reasonText, resetTimestamp, allowPause) {
  const params = new URLSearchParams({
    domain: domain || "",
    reason: reason || "limit_reached",
    reasonText: reasonText || "",
    resetAt: resetTimestamp ? String(resetTimestamp) : "",
    allowPause: allowPause ? "true" : "false"
  });
  return chrome.runtime.getURL(`block.html?${params.toString()}`);
}

// Record active browsing time
async function recordUsageTime(domain, elapsedSeconds) {
  if (elapsedSeconds <= 0) return;
  const norm = normalizeDomain(domain);
  const dateKey = getDateKey();
  const hourKey = getCurrentHour();
  const storeKey = `usage_${dateKey}`;

  const data = await chrome.storage.local.get(storeKey);
  const dayData = data[storeKey] || {};
  if (!dayData[norm]) {
    dayData[norm] = { totalSeconds: 0, hours: {}, pausesUsed: 0 };
  }
  if (!dayData[norm].hours) {
    dayData[norm].hours = {};
  }

  dayData[norm].totalSeconds = (dayData[norm].totalSeconds || 0) + elapsedSeconds;
  dayData[norm].hours[hourKey] = (dayData[norm].hours[hourKey] || 0) + elapsedSeconds;

  await chrome.storage.local.set({ [storeKey]: dayData });
}

// Apply pause to a domain (Only allowed if rule.allowPause is true!)
async function applyPause(domain, durationMinutes = 5) {
  const norm = normalizeDomain(domain);
  let ruleIdx = cachedRules.findIndex(r => normalizeDomain(r.domain) === norm);
  if (ruleIdx === -1) {
    ruleIdx = cachedRules.findIndex(r => matchesRuleDomain(norm, r.domain));
  }
  if (ruleIdx === -1) {
    throw new Error("No rule found for domain " + domain);
  }

  const rule = cachedRules[ruleIdx];
  // Strict mode enforcement
  if (!rule.allowPause) {
    throw new Error("Strict Mode is active: Pausing is disabled for this website.");
  }

  const usage = await getDomainUsage(norm);
  if (rule.maxPausesPerDay && usage.pausesUsedToday >= rule.maxPausesPerDay) {
    throw new Error(`Daily pause limit (${rule.maxPausesPerDay}) reached for today.`);
  }

  // Increment pauses used
  const dateKey = getDateKey();
  const storeKey = `usage_${dateKey}`;
  const data = await chrome.storage.local.get(storeKey);
  const dayData = data[storeKey] || {};
  if (!dayData[norm]) dayData[norm] = { totalSeconds: 0, hours: {}, pausesUsed: 0 };
  dayData[norm].pausesUsed = (dayData[norm].pausesUsed || 0) + 1;
  await chrome.storage.local.set({ [storeKey]: dayData });

  // Set pause timestamp
  const pauseUntil = Date.now() + (durationMinutes * 60 * 1000);
  cachedRules[ruleIdx].pauseUntil = pauseUntil;
  await chrome.storage.local.set({ rules: cachedRules });

  // Update extension badge
  updateBadgeForCurrentTab();

  return { success: true, pauseUntil, remainingMinutes: durationMinutes };
}

// Cancel / resume pause early
async function resumeBlockNow(domain) {
  const norm = normalizeDomain(domain);
  let ruleIdx = cachedRules.findIndex(r => normalizeDomain(r.domain) === norm);
  if (ruleIdx === -1) {
    ruleIdx = cachedRules.findIndex(r => matchesRuleDomain(norm, r.domain));
  }
  if (ruleIdx !== -1) {
    delete cachedRules[ruleIdx].pauseUntil;
    await chrome.storage.local.set({ rules: cachedRules });
  }
  // Re-check tabs
  checkAllTabsForBlocks();
  return { success: true };
}

// Start a quick timed block (e.g. 30 mins, until midnight, or permanent)
async function startTimedBlock(domain, durationMinutes, allowPause = false) {
  if (isInternalOrSystemTarget(domain)) {
    throw new Error("Cannot restrict FocusGuard dashboard or browser system pages.");
  }
  const norm = normalizeDomain(domain);
  let ruleIdx = cachedRules.findIndex(r => normalizeDomain(r.domain) === norm);
  if (ruleIdx === -1) {
    ruleIdx = cachedRules.findIndex(r => matchesRuleDomain(norm, r.domain));
  }
  let timedBlockUntil = null;
  let blockMode = "timed";

  if (durationMinutes === "until_midnight") {
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    timedBlockUntil = midnight.getTime();
  } else if (durationMinutes === "until_tomorrow") {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(8, 0, 0, 0);
    timedBlockUntil = tomorrow.getTime();
  } else if (durationMinutes === "permanent") {
    blockMode = "permanent";
    timedBlockUntil = null;
  } else {
    const mins = parseInt(durationMinutes, 10) || 30;
    timedBlockUntil = Date.now() + (mins * 60 * 1000);
  }

  if (ruleIdx !== -1) {
    cachedRules[ruleIdx].blockMode = blockMode;
    cachedRules[ruleIdx].timedBlockUntil = timedBlockUntil;
    cachedRules[ruleIdx].allowPause = allowPause;
    cachedRules[ruleIdx].enabled = true;
    delete cachedRules[ruleIdx].pauseUntil;
  } else {
    // Create new rule for this domain
    const newRule = {
      id: "rule_" + Date.now(),
      domain: norm,
      enabled: true,
      hourlyLimitMinutes: 0,
      dailyLimitMinutes: 0,
      blockMode: blockMode,
      timedBlockUntil: timedBlockUntil,
      allowPause: allowPause,
      createdAt: Date.now()
    };
    cachedRules.push(newRule);
  }

  await chrome.storage.local.set({ rules: cachedRules });
  checkAllTabsForBlocks();
  updateBadgeForCurrentTab();
  return { success: true, timedBlockUntil, blockMode };
}

// Unblock a domain from an active timed block
async function unblockDomain(domain) {
  const norm = normalizeDomain(domain);
  let ruleIdx = cachedRules.findIndex(r => normalizeDomain(r.domain) === norm);
  if (ruleIdx === -1) {
    ruleIdx = cachedRules.findIndex(r => matchesRuleDomain(norm, r.domain));
  }
  if (ruleIdx !== -1) {
    const rule = cachedRules[ruleIdx];
    // Strict mode server-side check: zero bypass permitted
    const isStrictMode = !rule.allowPause;
    const isTimedActive = (rule.blockMode === "timed" && rule.timedBlockUntil && rule.timedBlockUntil > Date.now()) || (rule.blockMode === "permanent");

    if (isStrictMode && cachedSettings.strictModeLock && isTimedActive) {
      throw new Error(`Strict Mode is active: ${norm} cannot be unblocked until the timer expires.`);
    }

    cachedRules[ruleIdx].blockMode = "limit_only";
    delete cachedRules[ruleIdx].timedBlockUntil;
    delete cachedRules[ruleIdx].pauseUntil;
    await chrome.storage.local.set({ rules: cachedRules });
  }
  await checkAllTabsForBlocks();
  updateBadgeForCurrentTab();
  return { success: true };
}

// Convert an active flexible block into a hard block (Strict Mode, unpausable)
async function convertToHardBlock(domain) {
  await ensureStorageLoaded();
  if (isInternalOrSystemTarget(domain)) {
    throw new Error("Cannot restrict FocusGuard dashboard or browser system pages.");
  }
  const norm = normalizeDomain(domain);
  if (!norm) {
    throw new Error("Invalid domain specified.");
  }

  let ruleIdx = cachedRules.findIndex(r => normalizeDomain(r.domain) === norm);
  if (ruleIdx === -1) {
    ruleIdx = cachedRules.findIndex(r => matchesRuleDomain(norm, r.domain));
  }
  if (ruleIdx === -1) {
    // If no existing rule, create a new strict timed block rule
    const newRule = {
      id: "rule_" + Date.now(),
      domain: norm,
      enabled: true,
      hourlyLimitMinutes: 0,
      dailyLimitMinutes: 0,
      blockMode: "timed",
      timedBlockUntil: Date.now() + (30 * 60 * 1000),
      allowPause: false, // Strict mode
      createdAt: Date.now()
    };
    cachedRules.push(newRule);
    ruleIdx = cachedRules.length - 1;
  } else {
    // Upgrade existing rule to Strict Mode (Hard Block)
    cachedRules[ruleIdx].allowPause = false;
    delete cachedRules[ruleIdx].pauseUntil;
    cachedRules[ruleIdx].enabled = true;
  }

  await chrome.storage.local.set({ rules: cachedRules });
  storageInitPromise = Promise.resolve({ rules: cachedRules, settings: cachedSettings });
  await checkAllTabsForBlocks();
  updateBadgeForCurrentTab();

  return {
    success: true,
    domain: norm,
    allowPause: false,
    rule: cachedRules[ruleIdx]
  };
}

// Extend an active or existing block on a domain
async function extendBlock(domain, additionalMinutes, currentResetTimestamp = null) {
  await ensureStorageLoaded();

  if (isInternalOrSystemTarget(domain)) {
    throw new Error("Cannot restrict FocusGuard dashboard or browser system pages.");
  }
  const norm = normalizeDomain(domain);
  if (!norm) {
    throw new Error("Invalid domain specified.");
  }

  // Find existing rule (matches exact domain, or wildcard)
  let ruleIdx = cachedRules.findIndex(r => normalizeDomain(r.domain) === norm);
  if (ruleIdx === -1) {
    ruleIdx = cachedRules.findIndex(r => matchesRuleDomain(norm, r.domain));
  }
  const now = Date.now();

  // Determine base timestamp to extend from:
  // Must be the LARGEST of:
  // 1. Current clock time (now)
  // 2. Existing timedBlockUntil on the rule (if in the future)
  // 3. currentResetTimestamp sent from the block screen (e.g. from an hourly limit reset, daily limit reset, or previous block)
  let baseTimestamp = now;
  if (ruleIdx !== -1 && cachedRules[ruleIdx].timedBlockUntil && cachedRules[ruleIdx].timedBlockUntil > baseTimestamp) {
    baseTimestamp = cachedRules[ruleIdx].timedBlockUntil;
  }
  if (currentResetTimestamp) {
    const passedTs = parseInt(currentResetTimestamp, 10);
    if (!isNaN(passedTs) && passedTs > baseTimestamp) {
      baseTimestamp = passedTs;
    }
  }

  let newUntil = baseTimestamp;
  let blockMode = "timed";

  if (additionalMinutes === "until_midnight") {
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    newUntil = midnight.getTime();
  } else if (additionalMinutes === "until_tomorrow") {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(8, 0, 0, 0);
    newUntil = tomorrow.getTime();
  } else {
    const mins = parseInt(additionalMinutes, 10) || 30;
    newUntil = baseTimestamp + (mins * 60 * 1000);
  }

  if (ruleIdx !== -1) {
    cachedRules[ruleIdx].blockMode = blockMode;
    cachedRules[ruleIdx].timedBlockUntil = newUntil;
    cachedRules[ruleIdx].enabled = true;
    delete cachedRules[ruleIdx].pauseUntil;
  } else {
    const newRule = {
      id: "rule_" + Date.now(),
      domain: norm,
      enabled: true,
      hourlyLimitMinutes: 0,
      dailyLimitMinutes: 0,
      blockMode: blockMode,
      timedBlockUntil: newUntil,
      allowPause: false, // Strict by default when extended
      createdAt: Date.now()
    };
    cachedRules.push(newRule);
  }

  await chrome.storage.local.set({ rules: cachedRules });
  storageInitPromise = Promise.resolve({ rules: cachedRules, settings: cachedSettings });
  await checkAllTabsForBlocks();
  updateBadgeForCurrentTab();

  return {
    success: true,
    newUntil: newUntil,
    domain: norm,
    rule: ruleIdx !== -1 ? cachedRules[ruleIdx] : cachedRules[cachedRules.length - 1]
  };
}

// Check all open tabs and redirect if blocked
async function checkAllTabsForBlocks() {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.url) continue;
      const status = await evaluateDomainStatus(tab.url);
      if (status.blocked) {
        const blockUrl = getBlockPageUrl(
          status.domain,
          status.reason,
          status.reasonText,
          status.resetTimestamp || status.unblockTimestamp,
          status.allowPause
        );
        // Avoid redirecting if already on block page for this domain
        if (!tab.url.startsWith(chrome.runtime.getURL("block.html")) || !tab.url.includes(status.domain)) {
          chrome.tabs.update(tab.id, { url: blockUrl });
        }
      }
    }
  } catch (e) {
    console.error("Error checking tabs:", e);
  }
}

// Update icon badge text on the active tab
async function updateBadgeForCurrentTab() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tabs || tabs.length === 0 || !tabs[0].url) {
      chrome.action.setBadgeText({ text: "" });
      return;
    }

    const currentTab = tabs[0];
    const status = await evaluateDomainStatus(currentTab.url);

    if (!status.monitored) {
      chrome.action.setBadgeText({ text: "" });
      return;
    }

    if (status.blocked) {
      chrome.action.setBadgeText({ text: "LOCK" });
      chrome.action.setBadgeBackgroundColor({ color: "#EF4444" }); // Red
    } else if (status.paused) {
      const minLeft = Math.ceil(status.pauseRemainingSeconds / 60);
      chrome.action.setBadgeText({ text: `${minLeft}m` });
      chrome.action.setBadgeBackgroundColor({ color: "#F59E0B" }); // Amber
    } else {
      // Find smallest remaining time
      let minRemaining = null;
      if (status.hourlyRemainingSec !== null) minRemaining = status.hourlyRemainingSec;
      if (status.dailyRemainingSec !== null) {
        if (minRemaining === null || status.dailyRemainingSec < minRemaining) {
          minRemaining = status.dailyRemainingSec;
        }
      }

      if (minRemaining !== null) {
        const mins = Math.ceil(minRemaining / 60);
        chrome.action.setBadgeText({ text: `${mins}m` });
        if (mins <= 2) {
          chrome.action.setBadgeBackgroundColor({ color: "#EF4444" });
        } else if (mins <= 5) {
          chrome.action.setBadgeBackgroundColor({ color: "#F59E0B" });
        } else {
          chrome.action.setBadgeBackgroundColor({ color: "#3B82F6" }); // Blue
        }
      } else {
        chrome.action.setBadgeText({ text: "ON" });
        chrome.action.setBadgeBackgroundColor({ color: "#10B981" }); // Green
      }
    }
  } catch (e) {
    // Ignore badge errors
  }
}

// --------------------------------------------------------------------------
// Event Listeners (Registered synchronously at top level for Safari MV3)
// --------------------------------------------------------------------------

// 1. Navigation / Tab update listener
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === "loading") {
    await ensureStorageLoaded();
    const targetUrl = changeInfo.url || tab.url;
    if (!targetUrl) return;

    const status = await evaluateDomainStatus(targetUrl);
    if (status.blocked) {
      const blockUrl = getBlockPageUrl(
        status.domain,
        status.reason,
        status.reasonText,
        status.resetTimestamp || status.unblockTimestamp,
        status.allowPause
      );
      chrome.tabs.update(tabId, { url: blockUrl });
    }
  }
  updateBadgeForCurrentTab();
});

// 2. Tab focus change listener
chrome.tabs.onActivated.addListener(async () => {
  await ensureStorageLoaded();
  updateBadgeForCurrentTab();
});

// 3. Window focus change listener
chrome.windows.onFocusChanged.addListener(async () => {
  await ensureStorageLoaded();
  updateBadgeForCurrentTab();
});

// 4. Periodic Alarm listener (heartbeat & tick checks)
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "focusguard_ticker") {
    await ensureStorageLoaded();
    // Check if any open tab needs redirect
    await checkAllTabsForBlocks();
    // Update active tab badge
    updateBadgeForCurrentTab();
  }
});

// 5. Message listener from popup, options, block page, content script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Use async handler pattern
  (async () => {
    try {
      await ensureStorageLoaded();

      switch (message.action) {
        // Instant check called at document_start by content.js
        case "checkStatus": {
          const status = await evaluateDomainStatus(message.url);
          if (status.blocked) {
            status.blockUrl = getBlockPageUrl(
              status.domain,
              status.reason,
              status.reasonText,
              status.resetTimestamp || status.unblockTimestamp,
              status.allowPause
            );
          }
          sendResponse(status);
          break;
        }

        // Active browsing heartbeat sent every 2s by content.js
        case "heartbeat": {
          const domain = normalizeDomain(message.domain);
          const elapsed = message.elapsedSeconds || 2;
          await recordUsageTime(domain, elapsed);

          // Re-evaluate status after incrementing usage
          const status = await evaluateDomainStatus(domain);
          if (status.blocked) {
            status.blockUrl = getBlockPageUrl(
              status.domain,
              status.reason,
              status.reasonText,
              status.resetTimestamp || status.unblockTimestamp,
              status.allowPause
            );
            // Also redirect tab directly if sender tab is known
            if (sender.tab && sender.tab.id) {
              chrome.tabs.update(sender.tab.id, { url: status.blockUrl });
            }
          }

          updateBadgeForCurrentTab();
          sendResponse(status);
          break;
        }

        // Pause website (only if allowPause is true)
        case "applyPause": {
          const result = await applyPause(message.domain, message.durationMinutes || 5);
          sendResponse(result);
          break;
        }

        // Resume block immediately
        case "resumeBlock": {
          const result = await resumeBlockNow(message.domain);
          sendResponse(result);
          break;
        }

        // Start timed block
        case "startTimedBlock": {
          const result = await startTimedBlock(
            message.domain,
            message.durationMinutes,
            message.allowPause
          );
          sendResponse(result);
          break;
        }

        // Unblock domain
        case "unblockDomain": {
          const result = await unblockDomain(message.domain);
          sendResponse(result);
          break;
        }

        // Convert flexible/pausable block to hard block (Strict Mode)
        case "convertToHardBlock": {
          const result = await convertToHardBlock(message.domain);
          sendResponse(result);
          break;
        }

        // Extend active block
        case "extendBlock": {
          const result = await extendBlock(
            message.domain,
            message.additionalMinutes,
            message.currentResetTimestamp
          );
          sendResponse(result);
          break;
        }

        // Get full status for popup
        case "getPopupData": {
          const status = await evaluateDomainStatus(message.url);
          const allRules = cachedRules;
          const todayUsage = await chrome.storage.local.get(`usage_${getDateKey()}`);
          sendResponse({
            currentSite: status,
            rules: allRules,
            settings: cachedSettings,
            todayUsage: todayUsage[`usage_${getDateKey()}`] || {}
          });
          break;
        }

        // Save updated rules from options page
        case "saveRules": {
          cachedRules = (message.rules || []).filter(r => !isInternalOrSystemTarget(r.domain));
          await chrome.storage.local.set({ rules: cachedRules });
          storageInitPromise = Promise.resolve({ rules: cachedRules, settings: cachedSettings });
          await checkAllTabsForBlocks();
          updateBadgeForCurrentTab();
          sendResponse({ success: true });
          break;
        }

        // Save settings from options page
        case "saveSettings": {
          cachedSettings = { ...cachedSettings, ...(message.settings || {}) };
          await chrome.storage.local.set({ settings: cachedSettings });
          storageInitPromise = Promise.resolve({ rules: cachedRules, settings: cachedSettings });
          sendResponse({ success: true });
          break;
        }

        // Get options page data
        case "getOptionsData": {
          const dateKey = getDateKey();
          const storeKey = `usage_${dateKey}`;
          const usageData = await chrome.storage.local.get(storeKey);
          sendResponse({
            rules: cachedRules,
            settings: cachedSettings,
            todayUsage: usageData[storeKey] || {},
            currentDate: dateKey
          });
          break;
        }

        default:
          sendResponse({ error: "Unknown action: " + message.action });
      }
    } catch (err) {
      console.error("FocusGuard message handler error:", err);
      sendResponse({ error: err.message || String(err) });
    }
  })();

  return true; // Keep message channel open for async response
});

// Setup on install or update
chrome.runtime.onInstalled.addListener(async () => {
  await ensureStorageLoaded();
  // Create 1-minute recurring alarm to keep checks active
  chrome.alarms.create("focusguard_ticker", { periodInMinutes: 1 });
  updateBadgeForCurrentTab();
});

// Initial load
ensureStorageLoaded();
