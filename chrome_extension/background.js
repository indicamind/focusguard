/**
 * FocusGuard - Background Service Worker
 * Chrome Extension (Manifest V3 — service worker)
 *
 * The service worker is terminated after ~30s idle, so NOTHING may live only in memory:
 * rules/settings/usage are in chrome.storage.local, and the "which tab is the user on"
 * snapshot is mirrored into chrome.storage.session (see loadSessionState/persistSessionState).
 *
 * Handles:
 * - Domain matching and normalization
 * - Rule evaluation (Hourly limit, Daily limit, Timed complete block, Scheduled block)
 * - Pause management (Flexible vs Strict Unpausable mode)
 * - Time tracking heartbeat and storage persistence
 * - Tab redirection and alarms
 */

const actionApi = (typeof chrome !== "undefined" && chrome.action) || null;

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

// Check if a target URL or domain is an internal extension page, extension-ID host, or browser system page.
// NOTE: this must be strict. Matching on substrings such as "block.html" would let any site
// escape its rules just by putting that text in its URL (e.g. https://youtube.com/?x=block.html).
const INTERNAL_SCHEME_RE =
  /^(chrome-extension|moz-extension|safari-web-extension|chrome|chrome-untrusted|chrome-search|chrome-error|devtools|edge|about|safari|view-source|file|data|blob|javascript):/;
// Chrome extension IDs are 32 chars from a-p; Safari/other builds use UUIDs.
const EXT_ID_HOST_RE = /^[a-p]{32}$/;
const UUID_HOST_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isInternalOrSystemTarget(urlOrDomain) {
  if (!urlOrDomain) return true;
  const s = String(urlOrDomain).toLowerCase().trim();
  if (!s) return true;
  if (INTERNAL_SCHEME_RE.test(s)) return true;

  try {
    const extBase = chrome.runtime.getURL("").toLowerCase();
    if (extBase && s.startsWith(extBase)) return true;
  } catch (e) {}

  const norm = normalizeDomain(s);
  if (!norm) return true;
  if (EXT_ID_HOST_RE.test(norm) || UUID_HOST_RE.test(norm)) return true;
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

function isPlaceholderDomain(domain) {
  if (!domain) return true;
  const s = String(domain).toLowerCase().trim().replace(/\s+/g, " ");
  if (s === "website" || s === "current website" || s === "browser system page") return true;
  if (s === "focusguard dashboard" || s === "focusguard block screen") return true;
  if (s === "unknown tab" || s === "unknown" || s.includes("unknown tab")) return true;
  return false;
}

async function resolveBlockTargetDomain(domainHint, preferredTabId = null) {
  if (!isPlaceholderDomain(domainHint)) {
    const norm = normalizeDomain(domainHint);
    if (norm && !isInternalOrSystemTarget(norm)) return norm;
  }

  const tryTab = async (tabId) => {
    if (tabId == null) return null;
    try {
      const tab = await chrome.tabs.get(tabId);
      const url = await resolveTabUrl(tab);
      if (isHttpPageUrl(url)) {
        const norm = normalizeDomain(url);
        if (norm && !isInternalOrSystemTarget(norm)) return norm;
      }
    } catch (e) {}
    return null;
  };

  const fromPreferred = await tryTab(preferredTabId);
  if (fromPreferred) return fromPreferred;

  const active = await getActiveBrowserTab();
  if (active.url) {
    const norm = normalizeDomain(active.url);
    if (norm && !isInternalOrSystemTarget(norm)) return norm;
  }
  if (active.id != null) {
    const fromActive = await tryTab(active.id);
    if (fromActive) return fromActive;
  }

  const last = getLastUserHttpTab();
  if (last.id != null) {
    try {
      const tab = await chrome.tabs.get(last.id);
      if (tab && tab.active) {
        if (last.domain && !isInternalOrSystemTarget(last.domain) && !isPlaceholderDomain(last.domain)) {
          return last.domain;
        }
        const fromLast = await tryTab(last.id);
        if (fromLast) return fromLast;
      }
    } catch (e) {}
  }
  return null;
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

/**
 * Serialises read-modify-write sequences on chrome.storage.local. Several tabs send heartbeats
 * concurrently; without this, two handlers read the same usage blob and the later write drops
 * the earlier increment (usage under-counted, limits last longer than configured).
 */
let storageWriteChain = Promise.resolve();
function withStorageLock(fn) {
  const run = storageWriteChain.then(fn, fn);
  storageWriteChain = run.catch(() => {});
  return run;
}

/** Never index storage.local.get results without this (can be undefined on error). */
async function storageLocalGet(keys) {
  try {
    const data = await chrome.storage.local.get(keys);
    return data && typeof data === "object" ? data : {};
  } catch (err) {
    console.error("FocusGuard storageLocalGet:", err);
    return {};
  }
}

function ensureStorageLoaded() {
  if (!storageInitPromise) {
    storageInitPromise = initStorage();
  }
  return storageInitPromise;
}

// Load data from storage on startup
async function initStorage() {
  try {
    const [data] = await Promise.all([storageLocalGet(["rules", "settings"]), loadSessionState()]);
    if (data.rules && Array.isArray(data.rules)) {
      cachedRules = data.rules.filter(
        (r) => !isInternalOrSystemTarget(r.domain) && !isPlaceholderDomain(r.domain)
      );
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
    await sanitizePlaceholderRules();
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
  const data = await storageLocalGet(storeKey);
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
    const lowered = String(targetUrlOrDomain || "").toLowerCase();
    const isDashboard = lowered.includes("options.html");
    const isBlock = lowered.includes("block.html");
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

function displayDomainForBlockPage(domain, sourceUrl) {
  if (sourceUrl && isHttpPageUrl(sourceUrl)) {
    const fromPage = normalizeDomain(sourceUrl);
    if (fromPage && !isPlaceholderDomain(fromPage)) return fromPage;
  }
  if (domain && !isPlaceholderDomain(domain)) return normalizeDomain(domain);
  return "This website";
}

// Generate the URL to redirect to when blocked
function getBlockPageUrl(domain, reason, reasonText, resetTimestamp, allowPause, sourceUrl = "") {
  const displayDomain = displayDomainForBlockPage(domain, sourceUrl);
  const params = new URLSearchParams({
    domain: displayDomain,
    reason: reason || "limit_reached",
    reasonText: reasonText || "",
    resetAt: resetTimestamp ? String(resetTimestamp) : "",
    allowPause: allowPause ? "true" : "false"
  });
  if (sourceUrl) params.set("sourceUrl", sourceUrl);
  return chrome.runtime.getURL(`block.html?${params.toString()}`);
}

async function rememberBlockedSiteContext(domain, sourceUrl) {
  const norm = normalizeDomain(domain || sourceUrl || "");
  if (!norm || isPlaceholderDomain(norm)) {
    if (sourceUrl && isHttpPageUrl(sourceUrl)) {
      const fromUrl = normalizeDomain(sourceUrl);
      if (fromUrl && !isPlaceholderDomain(fromUrl)) {
        await chrome.storage.local.set({
          focusguard_last_block: { domain: fromUrl, sourceUrl, at: Date.now() }
        });
      }
    }
    return;
  }
  await chrome.storage.local.set({
    focusguard_last_block: {
      domain: norm,
      sourceUrl: sourceUrl || `https://${norm}/`,
      at: Date.now()
    }
  });
}

async function resolveBlockPageDisplayDomain(domainHint, sourceUrl) {
  if (!isPlaceholderDomain(domainHint)) {
    return normalizeDomain(domainHint);
  }
  if (sourceUrl && isHttpPageUrl(sourceUrl)) {
    const fromSource = normalizeDomain(sourceUrl);
    if (fromSource && !isPlaceholderDomain(fromSource)) return fromSource;
  }
  const stored = await storageLocalGet("focusguard_last_block");
  const last = stored.focusguard_last_block;
  if (
    last &&
    last.domain &&
    !isPlaceholderDomain(last.domain) &&
    Date.now() - (last.at || 0) < 4 * 60 * 60 * 1000
  ) {
    return normalizeDomain(last.domain);
  }
  const now = Date.now();
  const active = cachedRules.find(
    (r) =>
      r.enabled &&
      !isPlaceholderDomain(r.domain) &&
      ((r.blockMode === "timed" && r.timedBlockUntil && r.timedBlockUntil > now) ||
        r.blockMode === "permanent" ||
        (r.blockMode === "schedule" && isWithinSchedule(r.schedule)))
  );
  if (active) return normalizeDomain(active.domain);
  return "This website";
}

async function sanitizePlaceholderRules() {
  const placeholders = cachedRules.filter((r) => isPlaceholderDomain(r.domain));
  if (placeholders.length === 0) return;

  const stored = await storageLocalGet("focusguard_last_block");
  const last = stored.focusguard_last_block;
  const now = Date.now();

  for (const bad of placeholders) {
    const stillActive =
      (bad.blockMode === "timed" && bad.timedBlockUntil && bad.timedBlockUntil > now) ||
      bad.blockMode === "permanent";
    if (!stillActive) continue;

    let targetDomain = null;
    if (last && last.domain && !isPlaceholderDomain(last.domain)) {
      targetDomain = normalizeDomain(last.domain);
    }
    if (!targetDomain) continue;

    let existingIdx = cachedRules.findIndex(
      (r) => normalizeDomain(r.domain) === targetDomain && !isPlaceholderDomain(r.domain)
    );
    if (existingIdx !== -1) {
      cachedRules[existingIdx].blockMode = bad.blockMode;
      cachedRules[existingIdx].timedBlockUntil = bad.timedBlockUntil;
      cachedRules[existingIdx].allowPause = bad.allowPause;
      cachedRules[existingIdx].enabled = true;
    } else {
      cachedRules.push({
        ...bad,
        id: "rule_" + Date.now(),
        domain: targetDomain
      });
    }
  }

  // Drop placeholder rules even when we could not migrate (they break labels and matching)
  cachedRules = cachedRules.filter((r) => !isPlaceholderDomain(r.domain));
  await chrome.storage.local.set({ rules: cachedRules });
  storageInitPromise = Promise.resolve({ rules: cachedRules, settings: cachedSettings });
}

async function purgePlaceholderRulesNow() {
  const before = cachedRules.length;
  cachedRules = cachedRules.filter((r) => !isPlaceholderDomain(r.domain));
  if (cachedRules.length !== before) {
    await chrome.storage.local.set({ rules: cachedRules });
    storageInitPromise = Promise.resolve({ rules: cachedRules, settings: cachedSettings });
  }
}

// Record active browsing time
async function recordUsageTime(domain, elapsedSeconds) {
  if (!(elapsedSeconds > 0)) return;
  const norm = normalizeDomain(domain);
  if (!norm || isInternalOrSystemTarget(norm)) return;
  // Compute keys inside the lock so a write queued across midnight / the top of the hour
  // lands in the correct bucket.
  return withStorageLock(async () => {
    const storeKey = `usage_${getDateKey()}`;
    const hourKey = getCurrentHour();
    const data = await storageLocalGet(storeKey);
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
  });
}

const USAGE_RETENTION_DAYS = 90;

/** usage_YYYY-MM-DD keys otherwise accumulate forever and eventually hit the storage quota. */
async function pruneOldUsage() {
  try {
    const all = await storageLocalGet(null);
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - USAGE_RETENTION_DAYS);
    const cutoffKey = getDateKey(cutoff);
    const stale = Object.keys(all).filter(
      (k) => /^usage_\d{4}-\d{2}-\d{2}$/.test(k) && k.slice(6) < cutoffKey
    );
    if (stale.length) await chrome.storage.local.remove(stale);
  } catch (e) {
    console.warn("FocusGuard pruneOldUsage:", e);
  }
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

  // Check the daily pause cap and consume a pause atomically (double-clicks / two block tabs
  // could otherwise both pass the check and exceed the cap).
  await withStorageLock(async () => {
    const storeKey = `usage_${getDateKey()}`;
    const data = await storageLocalGet(storeKey);
    const dayData = data[storeKey] || {};
    if (!dayData[norm]) dayData[norm] = { totalSeconds: 0, hours: {}, pausesUsed: 0 };
    const used = dayData[norm].pausesUsed || 0;
    if (rule.maxPausesPerDay && used >= rule.maxPausesPerDay) {
      throw new Error(`Daily pause limit (${rule.maxPausesPerDay}) reached for today.`);
    }
    dayData[norm].pausesUsed = used + 1;
    await chrome.storage.local.set({ [storeKey]: dayData });
  });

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
  await checkAllTabsForBlocks();
  return { success: true };
}

// Start a quick timed block (e.g. 30 mins, until midnight, or permanent)
async function startTimedBlock(domain, durationMinutes, allowPause = false, preferredTabId = null) {
  const norm = await resolveBlockTargetDomain(domain, preferredTabId);
  if (!norm || isPlaceholderDomain(norm)) {
    throw new Error("Could not determine which website to block. Click the site tab, then open FocusGuard again.");
  }
  if (isInternalOrSystemTarget(norm)) {
    throw new Error("Cannot restrict FocusGuard dashboard or browser system pages.");
  }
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
  storageInitPromise = Promise.resolve({ rules: cachedRules, settings: cachedSettings });

  const status = await evaluateDomainStatus(norm);
  let blockUrl = null;

  await enforceBlockAcrossOpenTabs(norm);
  updateBadgeForCurrentTab();

  let redirectTabId = preferredTabId;
  let redirectSourceUrl = "";
  if (redirectTabId == null) {
    const activeTab = await getActiveBrowserTab();
    redirectTabId = activeTab.id;
    redirectSourceUrl = activeTab.url || "";
  } else {
    try {
      const tab = await chrome.tabs.get(redirectTabId);
      redirectSourceUrl = await resolveTabUrl(tab);
    } catch (e) {}
  }

  if (status.blocked) {
    blockUrl = getBlockPageUrl(
      norm,
      status.reason,
      status.reasonText,
      status.resetTimestamp || status.unblockTimestamp,
      status.allowPause,
      redirectSourceUrl
    );
  }

  if (blockUrl && redirectTabId != null) {
    await redirectTabToBlockUrl(redirectTabId, redirectSourceUrl, blockUrl);
  }

  return {
    success: true,
    timedBlockUntil,
    blockMode,
    blockUrl,
    tabId: redirectTabId
  };
}

/** A rule that is actively locked in strict mode (unpausable timed/permanent block). */
function isStrictLockedNow(rule) {
  if (!rule || !rule.enabled || rule.allowPause) return false;
  if (!cachedSettings.strictModeLock) return false;
  return (
    rule.blockMode === "permanent" ||
    (rule.blockMode === "timed" && rule.timedBlockUntil && rule.timedBlockUntil > Date.now())
  );
}

/**
 * Enforce strict mode on the service-worker side, not just in the options UI: a saveRules
 * payload may not delete, disable, loosen or shorten a rule that is strictly locked right now.
 * (Extending the block or editing unrelated fields is still allowed.)
 */
function assertStrictLocksRespected(current, incoming) {
  for (const old of current) {
    if (!isStrictLockedNow(old)) continue;
    const next = incoming.find((r) => r.id === old.id);
    const name = normalizeDomain(old.domain);
    if (!next) {
      throw new Error(`Strict Mode is active: ${name} cannot be removed until the timer expires.`);
    }
    const stillLocked =
      next.enabled &&
      !next.allowPause &&
      normalizeDomain(next.domain) === name &&
      (old.blockMode === "permanent"
        ? next.blockMode === "permanent"
        : next.blockMode === "permanent" ||
          (next.blockMode === "timed" && (next.timedBlockUntil || 0) >= old.timedBlockUntil));
    if (!stillLocked) {
      throw new Error(`Strict Mode is active: ${name} cannot be loosened until the timer expires.`);
    }
  }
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

    // Only timed/permanent blocks are lifted; a schedule rule keeps its schedule.
    if (rule.blockMode === "timed" || rule.blockMode === "permanent") {
      cachedRules[ruleIdx].blockMode = "limit_only";
    }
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
  // "Extend" must never shorten a block (e.g. until_midnight on a block that ends tomorrow).
  if (baseTimestamp > newUntil) newUntil = baseTimestamp;

  if (ruleIdx !== -1 && cachedRules[ruleIdx].blockMode === "permanent") {
    // Already blocked forever; extending must not downgrade it to a timed block.
    newUntil = null;
    blockMode = "permanent";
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

// Resolve the active normal browser tab URL (reliable from background; popups confuse currentWindow)
async function resolveTabUrl(tab) {
  if (!tab) return "";
  let url = tab.url || tab.pendingUrl || "";
  if (!url && tab.id != null) {
    try {
      const full = await chrome.tabs.get(tab.id);
      url = full.url || full.pendingUrl || "";
    } catch (e) {}
  }
  return url || "";
}

function isHttpPageUrl(url) {
  if (!url) return false;
  const lower = url.toLowerCase();
  return lower.startsWith("http://") || lower.startsWith("https://");
}

/** New tab, about:*, and other non-site pages — must not treat as last visited website. */
function isBrowserPrivilegedTabUrl(url) {
  if (url == null || url === "") return false;
  const lower = String(url).toLowerCase().trim();
  // chrome://newtab/, chrome://extensions, chrome-search://..., devtools://, edge://, about:blank, ...
  if (/^(about|chrome|chrome-untrusted|chrome-search|chrome-error|devtools|edge|safari|resource|view-source):/.test(lower)) {
    return true;
  }
  return isInternalOrSystemTarget(url);
}

/** Last normal http(s) tab — used when starting a block from the popup, not for popup display. */
let lastUserHttpTab = { id: null, url: "", domain: "" };

/** Most recently focused http(s) tab (reliable when toolbar popup steals focus). */
let lastActivatedHttpTab = { id: null, url: "", at: 0 };

/** Last tab the user activated (any URL — used to reconcile popup vs background). */
let lastActivatedTab = { id: null, url: "", at: 0 };

/**
 * Selected tab in a normal browser window, recorded while that window is focused.
 * Opening the toolbar popup steals focus, so the popup must use this snapshot.
 */
let foregroundTab = { id: null, windowId: null, url: "" };

/** Page URL reported by content scripts / navigation events, per tab. */
const tabPageUrlCache = new Map();

// ---- Persistence of the above across service-worker restarts (chrome.storage.session) ----
const SESSION_STATE_KEY = "focusguard_session_state";
let sessionPersistTimer = null;

function schedulePersistSessionState() {
  if (!chrome.storage.session || sessionPersistTimer) return;
  sessionPersistTimer = setTimeout(async () => {
    sessionPersistTimer = null;
    try {
      const recent = [...tabPageUrlCache.entries()]
        .sort((x, y) => y[1].at - x[1].at)
        .slice(0, 200);
      await chrome.storage.session.set({
        [SESSION_STATE_KEY]: {
          lastUserHttpTab,
          lastActivatedHttpTab,
          lastActivatedTab,
          foregroundTab,
          tabPageUrls: Object.fromEntries(recent)
        }
      });
    } catch (e) {
      // session storage unavailable — degrade to in-memory only
    }
  }, 150);
}

async function loadSessionState() {
  if (!chrome.storage.session) return;
  try {
    const data = await chrome.storage.session.get(SESSION_STATE_KEY);
    const st = data && data[SESSION_STATE_KEY];
    if (!st) return;
    // Anything this worker instance already learned (it is newer) wins over the stored copy.
    if (lastUserHttpTab.id == null && st.lastUserHttpTab) lastUserHttpTab = st.lastUserHttpTab;
    if (lastActivatedHttpTab.id == null && st.lastActivatedHttpTab) lastActivatedHttpTab = st.lastActivatedHttpTab;
    if (lastActivatedTab.id == null && st.lastActivatedTab) lastActivatedTab = st.lastActivatedTab;
    if (foregroundTab.id == null && st.foregroundTab) foregroundTab = st.foregroundTab;
    for (const [id, row] of Object.entries(st.tabPageUrls || {})) {
      const key = Number(id);
      if (!tabPageUrlCache.has(key)) tabPageUrlCache.set(key, row);
    }
  } catch (e) {
    console.warn("FocusGuard loadSessionState:", e);
  }
}

function forgetTab(tabId) {
  tabPageUrlCache.delete(tabId);
  if (foregroundTab.id === tabId) foregroundTab = { id: null, windowId: null, url: "" };
  if (lastUserHttpTab.id === tabId) lastUserHttpTab = { id: null, url: "", domain: "" };
  if (lastActivatedHttpTab.id === tabId) lastActivatedHttpTab = { id: null, url: "", at: 0 };
  if (lastActivatedTab.id === tabId) lastActivatedTab = { id: null, url: "", at: 0 };
  schedulePersistSessionState();
}

function noteForegroundTab(tabId, windowId, url) {
  if (tabId == null) return;
  const nextUrl = isHttpPageUrl(url) || (url && isBrowserPrivilegedTabUrl(url)) ? url : "";
  const sameTab = foregroundTab.id === tabId;
  foregroundTab = {
    id: tabId,
    windowId: windowId != null ? windowId : foregroundTab.windowId,
    url: nextUrl || (sameTab ? foregroundTab.url : "")
  };
  if (isHttpPageUrl(foregroundTab.url)) rememberTabPageUrl(tabId, foregroundTab.url);
  schedulePersistSessionState();
}

function rememberTabPageUrl(tabId, url) {
  if (tabId == null || !isHttpPageUrl(url)) return;
  tabPageUrlCache.set(tabId, { url, at: Date.now() });
  schedulePersistSessionState();
}

function getCachedTabPageUrl(tabId) {
  const row = tabPageUrlCache.get(tabId);
  if (!row) return "";
  if (Date.now() - row.at > 60 * 60 * 1000) {
    tabPageUrlCache.delete(tabId);
    return "";
  }
  return row.url;
}

async function resolveUrlFromContentScript(tabId) {
  if (tabId == null) return "";
  const cached = getCachedTabPageUrl(tabId);
  if (cached) return cached;
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(
        tabId,
        { action: "focusguard_get_page_info" },
        (response) => {
          if (chrome.runtime.lastError || !response || !response.url) {
            resolve("");
            return;
          }
          rememberTabPageUrl(tabId, response.url);
          resolve(response.url);
        }
      );
    } catch (e) {
      resolve("");
    }
  });
}

async function rememberUserHttpTab(tabOrId, urlHint) {
  let id = null;
  let url = (urlHint || "").trim();
  let activeFlag = null;
  if (typeof tabOrId === "number") {
    id = tabOrId;
  } else if (tabOrId && tabOrId.id != null) {
    id = tabOrId.id;
    if (!url) url = tabOrId.url || tabOrId.pendingUrl || "";
    if (typeof tabOrId.active === "boolean") activeFlag = tabOrId.active;
  }
  // A background tab (YouTube left open while reading Gmail) must not become "the current site".
  if (id != null) {
    if (activeFlag === null) {
      try {
        const tab = await chrome.tabs.get(id);
        activeFlag = !!(tab && tab.active);
      } catch (e) {
        return;
      }
    }
    if (activeFlag !== true) return;
  }
  if (id != null && !url) {
    try {
      url = await resolveTabUrl(await chrome.tabs.get(id));
    } catch (e) {}
  }
  if (!isHttpPageUrl(url)) return;
  const domain = normalizeDomain(url);
  if (!domain || isInternalOrSystemTarget(url)) return;
  lastUserHttpTab = { id, url, domain };
  schedulePersistSessionState();
}

function getLastUserHttpTab() {
  return { ...lastUserHttpTab };
}

function getMainFrameUrl(tabId) {
  if (tabId == null || !chrome.webNavigation || !chrome.webNavigation.getAllFrames) {
    return Promise.resolve("");
  }
  return new Promise((resolve) => {
    try {
      chrome.webNavigation.getAllFrames({ tabId }, (frames) => {
        if (chrome.runtime.lastError || !Array.isArray(frames)) {
          resolve("");
          return;
        }
        const main = frames.find((frame) => frame && frame.frameId === 0);
        resolve(main && main.url ? main.url : "");
      });
    } catch (e) {
      resolve("");
    }
  });
}

async function readLocationViaExecuteScript(tabId) {
  if (tabId == null || !chrome.scripting || !chrome.scripting.executeScript) return "";
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => location.href
    });
    const value = results && results[0] && results[0].result;
    return typeof value === "string" ? value : "";
  } catch (e) {
    // Restricted page (chrome://, Web Store, PDF viewer) or tab gone
    return "";
  }
}

/** URL for one specific tab. Live sources win over cache so a reused tab cannot stay stuck on an old site. */
async function readTabPageUrl(tabId, hintUrl) {
  if (isHttpPageUrl(hintUrl)) {
    if (tabId != null) rememberTabPageUrl(tabId, hintUrl);
    return hintUrl;
  }
  if (hintUrl && isBrowserPrivilegedTabUrl(hintUrl)) return hintUrl;
  if (tabId == null) return "";
  try {
    const url = await resolveTabUrl(await chrome.tabs.get(tabId));
    if (isHttpPageUrl(url)) {
      rememberTabPageUrl(tabId, url);
      return url;
    }
    if (url && isBrowserPrivilegedTabUrl(url)) return url;
  } catch (e) {}
  const frameUrl = await getMainFrameUrl(tabId);
  if (isHttpPageUrl(frameUrl)) {
    rememberTabPageUrl(tabId, frameUrl);
    return frameUrl;
  }
  if (frameUrl && isBrowserPrivilegedTabUrl(frameUrl)) return frameUrl;
  const fromPage = await resolveUrlFromContentScript(tabId);
  if (fromPage) return fromPage;
  const injected = await readLocationViaExecuteScript(tabId);
  if (isHttpPageUrl(injected)) {
    rememberTabPageUrl(tabId, injected);
    return injected;
  }
  if (injected && isBrowserPrivilegedTabUrl(injected)) return injected;
  const cached = getCachedTabPageUrl(tabId);
  if (cached) return cached;
  if (lastActivatedTab.id === tabId && lastActivatedTab.url) return lastActivatedTab.url;
  if (lastActivatedHttpTab.id === tabId && isHttpPageUrl(lastActivatedHttpTab.url)) {
    return lastActivatedHttpTab.url;
  }
  if (lastUserHttpTab.id === tabId && isHttpPageUrl(lastUserHttpTab.url)) {
    return lastUserHttpTab.url;
  }
  return "";
}

/**
 * The selected tab in a normal browser window.
 * While the toolbar popup is open, window focus is the popup, so this prefers the
 * tab recorded before that happened — and never a different background tab.
 */
async function getSelectedNormalTab() {
  let wins = [];
  try {
    const listed = await chrome.windows.getAll({ windowTypes: ["normal"] });
    wins = Array.isArray(listed) ? listed : [];
  } catch (e) {
    wins = [];
  }
  const normalIds = new Set(wins.map((w) => w.id));
  const focusedWin = wins.find((w) => w.focused) || null;

  let activeTabs = [];
  try {
    const queried = await chrome.tabs.query({ active: true });
    activeTabs = (Array.isArray(queried) ? queried : []).filter(
      (tab) => tab && tab.id != null && (normalIds.size === 0 || normalIds.has(tab.windowId))
    );
  } catch (e) {
    activeTabs = [];
  }

  let tab = null;
  if (foregroundTab.id != null) {
    tab = activeTabs.find((candidate) => candidate.id === foregroundTab.id) || null;
    if (!tab) {
      try {
        const stored = await chrome.tabs.get(foregroundTab.id);
        if (
          stored &&
          stored.active &&
          stored.id != null &&
          (normalIds.size === 0 || normalIds.has(stored.windowId))
        ) {
          tab = stored;
        }
      } catch (e) {}
    }
  }
  if (!tab && focusedWin) {
    tab = activeTabs.find((candidate) => candidate.windowId === focusedWin.id) || null;
    if (!tab) {
      try {
        const focusedTabs = await chrome.tabs.query({ active: true, windowId: focusedWin.id });
        if (focusedTabs && focusedTabs[0]) tab = focusedTabs[0];
      } catch (e) {}
    }
  }
  if (!tab && wins.length === 1) {
    try {
      const only = await chrome.tabs.query({ active: true, windowId: wins[0].id });
      if (only && only[0]) tab = only[0];
    } catch (e) {}
  }
  if (!tab && activeTabs.length === 1) tab = activeTabs[0];
  if (!tab && foregroundTab.id != null) {
    const url = await readTabPageUrl(foregroundTab.id, foregroundTab.url || "");
    return { id: foregroundTab.id, url: url || foregroundTab.url || "" };
  }
  if (!tab) return { id: null, url: "" };

  const hint =
    tab.url ||
    tab.pendingUrl ||
    (tab.id === foregroundTab.id ? foregroundTab.url : "") ||
    "";
  const url = await readTabPageUrl(tab.id, hint);
  noteForegroundTab(tab.id, tab.windowId, url);
  return { id: tab.id, url: url || "" };
}

async function getActiveTabInFocusedWindow() {
  return getSelectedNormalTab();
}

async function getActiveBrowserTab() {
  try {
    const focused = await getSelectedNormalTab();
    if (focused.id != null) return focused;
  } catch (e) {
    console.error("getActiveBrowserTab error:", e);
  }
  return { id: null, url: "" };
}

async function resolveTabUrlWithHints(tabId, hintUrl) {
  return readTabPageUrl(tabId, hintUrl);
}

async function resolveTabForPopup(message) {
  // Accept a URL from the popup only when it belongs to the tab that is actually selected.
  const hintedId = message && message.tabId != null ? message.tabId : null;
  const hintedUrl = ((message && message.url) || "").trim();
  if (hintedId != null && (isHttpPageUrl(hintedUrl) || isBrowserPrivilegedTabUrl(hintedUrl))) {
    try {
      const tab = await chrome.tabs.get(hintedId);
      if (tab && tab.active) {
        let normal = true;
        try {
          const win = await chrome.windows.get(tab.windowId);
          normal = !win || win.type === "normal";
        } catch (e) {}
        if (normal) {
          noteForegroundTab(hintedId, tab.windowId, hintedUrl);
          return { id: hintedId, url: hintedUrl };
        }
      }
    } catch (e) {}
  }

  const selected = await getSelectedNormalTab();
  if (
    selected.id != null &&
    !selected.url &&
    hintedId === selected.id &&
    (isHttpPageUrl(hintedUrl) || isBrowserPrivilegedTabUrl(hintedUrl))
  ) {
    return { id: selected.id, url: hintedUrl };
  }
  return { id: selected.id, url: selected.url || "" };
}

async function getActiveBrowserTabUrl() {
  const tab = await getActiveBrowserTab();
  return tab.url || "";
}

const extensionBlockPrefix = () => chrome.runtime.getURL("block.html");

async function redirectTabToBlockUrl(tabId, pageUrl, blockUrl) {
  if (tabId == null || !blockUrl) return false;
  try {
    if (pageUrl && isHttpPageUrl(pageUrl)) {
      const pageDomain = normalizeDomain(pageUrl);
      if (pageDomain && !isPlaceholderDomain(pageDomain)) {
        await rememberBlockedSiteContext(pageDomain, pageUrl);
      }
    }
    await chrome.tabs.update(tabId, { url: blockUrl });
    return true;
  } catch (err) {
    try {
      await chrome.tabs.sendMessage(tabId, {
        action: "focusguard_force_redirect",
        blockUrl
      });
      return true;
    } catch (e2) {
      console.error("FocusGuard redirect failed for tab", tabId, err, e2);
      return false;
    }
  }
}

/** Find open tabs by URL pattern. */
async function redirectTabsMatchingDomain(domain) {
  const norm = normalizeDomain(domain);
  if (!norm) return;
  const status = await evaluateDomainStatus(norm);
  if (!status.blocked) return;

  const patterns = [`*://${norm}/*`, `*://*.${norm}/*`];
  const seen = new Set();

  const redirectTab = async (tab) => {
    if (tab.id == null || seen.has(tab.id)) return;
    seen.add(tab.id);
    const pageUrl = await resolveTabUrl(tab);
    if (!pageUrl || !isHttpPageUrl(pageUrl) || pageUrl.startsWith(extensionBlockPrefix())) return;
    const tabDomain = normalizeDomain(pageUrl);
    if (!matchesRuleDomain(tabDomain, norm)) return;
    const blockUrl = getBlockPageUrl(
      status.domain,
      status.reason,
      status.reasonText,
      status.resetTimestamp || status.unblockTimestamp,
      status.allowPause,
      pageUrl
    );
    await redirectTabToBlockUrl(tab.id, pageUrl, blockUrl);
  };

  for (const pattern of patterns) {
    try {
      const matched = await chrome.tabs.query({ url: pattern });
      if (!Array.isArray(matched)) continue;
      for (const tab of matched) {
        await redirectTab(tab);
      }
    } catch (e) {
      // Ignore invalid/unsupported match patterns
    }
  }

  try {
    const allTabs = await chrome.tabs.query({});
    if (Array.isArray(allTabs)) {
      for (const tab of allTabs) {
        await redirectTab(tab);
      }
    }
  } catch (e) {
    console.warn("FocusGuard redirectTabsMatchingDomain fallback:", e);
  }
}

async function broadcastRecheckToHttpTabs() {
  let tabs = [];
  try {
    const result = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
    tabs = Array.isArray(result) ? result : [];
  } catch (e) {
    try {
      const result = await chrome.tabs.query({});
      tabs = Array.isArray(result) ? result : [];
    } catch (e2) {
      return;
    }
  }
  for (const tab of tabs) {
    if (tab.id == null) continue;
    try {
      await chrome.tabs.sendMessage(tab.id, { action: "focusguard_recheck" });
    } catch (e) {
      // Tab may not have content script yet
    }
  }
}

async function enforceBlockAcrossOpenTabs(domain) {
  await checkAllTabsForBlocks();
  try {
    if (domain) await redirectTabsMatchingDomain(domain);
  } catch (e) {
    console.warn("FocusGuard enforceBlockAcrossOpenTabs (domain redirect):", e);
  }
  try {
    await broadcastRecheckToHttpTabs();
  } catch (e) {
    console.warn("FocusGuard enforceBlockAcrossOpenTabs (broadcast):", e);
  }
}

async function redirectTabIfBlocked(tabId, pageUrl) {
  if (tabId == null || !pageUrl || !isHttpPageUrl(pageUrl)) return false;
  if (pageUrl.startsWith(extensionBlockPrefix())) return false;

  const pageDomain = normalizeDomain(pageUrl);
  if (pageDomain && !isPlaceholderDomain(pageDomain)) {
    await rememberBlockedSiteContext(pageDomain, pageUrl);
  }
  let status = await evaluateDomainStatus(pageUrl);

  // Rule saved as placeholder but user is on a real site — retarget rule to this hostname
  if (!status.blocked && pageDomain) {
    const now = Date.now();
    const badRule = cachedRules.find(
      (r) =>
        r.enabled &&
        isPlaceholderDomain(r.domain) &&
        ((r.blockMode === "timed" && r.timedBlockUntil && r.timedBlockUntil > now) ||
          r.blockMode === "permanent")
    );
    if (badRule) {
      const idx = cachedRules.findIndex((r) => r.id === badRule.id);
      if (idx !== -1) {
        cachedRules[idx].domain = pageDomain;
        await chrome.storage.local.set({ rules: cachedRules });
        status = await evaluateDomainStatus(pageUrl);
      }
    }
  } else if (status.blocked && status.rule && isPlaceholderDomain(status.rule.domain) && pageDomain) {
    const idx = cachedRules.findIndex((r) => r.id === status.rule.id);
    if (idx !== -1) {
      cachedRules[idx].domain = pageDomain;
      await chrome.storage.local.set({ rules: cachedRules });
      status = { ...status, domain: pageDomain };
    }
  }

  if (!status.blocked) return false;

  const blockUrl = getBlockPageUrl(
    status.domain,
    status.reason,
    status.reasonText,
    status.resetTimestamp || status.unblockTimestamp,
    status.allowPause,
    pageUrl
  );

  return redirectTabToBlockUrl(tabId, pageUrl, blockUrl);
}

// Check all open tabs and redirect if blocked
async function checkAllTabsForBlocks() {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      const url = await resolveTabUrl(tab);
      if (!url) continue;
      await redirectTabIfBlocked(tab.id, url);
    }
  } catch (e) {
    console.error("Error checking tabs:", e);
  }
}

// Update icon badge text on the active tab
async function updateBadgeForCurrentTab() {
  try {
    const selected = await getSelectedNormalTab();
    if (selected.id == null) {
      if (actionApi) actionApi.setBadgeText({ text: "" });
      return;
    }

    const tabUrl = selected.url || "";
    if (!tabUrl) {
      if (actionApi) actionApi.setBadgeText({ text: "" });
      return;
    }

    const status = await evaluateDomainStatus(tabUrl);

    if (!status.monitored) {
      if (actionApi) actionApi.setBadgeText({ text: "" });
      return;
    }

    if (status.blocked) {
      if (actionApi) {
        actionApi.setBadgeText({ text: "LOCK" });
        actionApi.setBadgeBackgroundColor({ color: "#EF4444" }); // Red
      }
    } else if (status.paused) {
      const minLeft = Math.ceil(status.pauseRemainingSeconds / 60);
      if (actionApi) {
        actionApi.setBadgeText({ text: `${minLeft}m` });
        actionApi.setBadgeBackgroundColor({ color: "#F59E0B" }); // Amber
      }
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
        if (actionApi) {
          actionApi.setBadgeText({ text: `${mins}m` });
          if (mins <= 2) {
            actionApi.setBadgeBackgroundColor({ color: "#EF4444" });
          } else if (mins <= 5) {
            actionApi.setBadgeBackgroundColor({ color: "#F59E0B" });
          } else {
            actionApi.setBadgeBackgroundColor({ color: "#3B82F6" }); // Blue
          }
        }
      } else {
        if (actionApi) {
          actionApi.setBadgeText({ text: "ON" });
          actionApi.setBadgeBackgroundColor({ color: "#10B981" }); // Green
        }
      }
    }
  } catch (e) {
    // Ignore badge errors
  }
}

// --------------------------------------------------------------------------
// Event Listeners (Registered synchronously at top level for MV3)
// --------------------------------------------------------------------------

// 1. Navigation / Tab update listener
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  // Always hydrate first: a cold-started worker has empty in-memory tab state.
  await ensureStorageLoaded();
  if (changeInfo.url) {
    rememberTabPageUrl(tabId, changeInfo.url);
    await rememberUserHttpTab(tab || tabId, changeInfo.url);
  }
  if (changeInfo.url || changeInfo.status === "loading" || changeInfo.status === "complete") {
    let targetUrl = changeInfo.url || "";
    if (!targetUrl) targetUrl = await resolveTabUrl(tab);
    if (targetUrl) await redirectTabIfBlocked(tabId, targetUrl);
  }
  updateBadgeForCurrentTab();
});

// 1b. New tab opened (e.g. Ctrl+click, Open in new tab)
chrome.tabs.onCreated.addListener(async (tab) => {
  await ensureStorageLoaded();
  const url = tab.pendingUrl || tab.url || "";
  if (url) await redirectTabIfBlocked(tab.id, url);
});

// 1c. Main-frame navigation. onBeforeNavigate redirects before the blocked page starts loading
// (less flash than waiting for the content script); onCommitted is the reliable backstop.
if (chrome.webNavigation) {
  if (chrome.webNavigation.onBeforeNavigate) {
    chrome.webNavigation.onBeforeNavigate.addListener(async (details) => {
      if (details.frameId !== 0 || !isHttpPageUrl(details.url)) return;
      await ensureStorageLoaded();
      await redirectTabIfBlocked(details.tabId, details.url);
    });
  }
  if (chrome.webNavigation.onCommitted) {
    chrome.webNavigation.onCommitted.addListener(async (details) => {
      if (details.frameId !== 0) return;
      await ensureStorageLoaded();
      rememberTabPageUrl(details.tabId, details.url);
      if (foregroundTab.id === details.tabId) noteForegroundTab(details.tabId, foregroundTab.windowId, details.url);
      await rememberUserHttpTab(details.tabId, details.url);
      await redirectTabIfBlocked(details.tabId, details.url);
    });
  }
}

// 1d. Drop per-tab state when a tab closes (also keeps the session snapshot small)
chrome.tabs.onRemoved.addListener(async (tabId) => {
  await ensureStorageLoaded();
  forgetTab(tabId);
});

// 2. Tab focus change listener — block when switching to a restricted tab
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  await ensureStorageLoaded();
  noteForegroundTab(activeInfo.tabId, activeInfo.windowId, "");
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    const url = await readTabPageUrl(activeInfo.tabId, await resolveTabUrl(tab));
    if (url) {
      noteForegroundTab(activeInfo.tabId, activeInfo.windowId, url);
      lastActivatedTab = { id: activeInfo.tabId, url, at: Date.now() };
      if (isHttpPageUrl(url)) {
        lastActivatedHttpTab = { id: activeInfo.tabId, url, at: Date.now() };
      }
      await rememberUserHttpTab(tab, url);
      await redirectTabIfBlocked(activeInfo.tabId, url);
    }
  } catch (e) {
    // ignore
  }
  updateBadgeForCurrentTab();
});

// 3. Window focus change listener. Ignore the toolbar popup so it cannot erase the real tab.
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  await ensureStorageLoaded();
  try {
    if (windowId != null && windowId !== chrome.windows.WINDOW_ID_NONE) {
      const win = await chrome.windows.get(windowId);
      if (win && win.type === "normal") {
        const tabs = await chrome.tabs.query({ active: true, windowId });
        const tab = tabs && tabs[0];
        if (tab && tab.id != null) {
          const url = await readTabPageUrl(tab.id, tab.url || tab.pendingUrl || "");
          noteForegroundTab(tab.id, windowId, url);
        }
      }
    }
  } catch (e) {}
  updateBadgeForCurrentTab();
});

// 4. Periodic Alarm listener (heartbeat & tick checks)
const TICKER_ALARM = "focusguard_ticker";
const PRUNE_ALARM = "focusguard_prune";

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === TICKER_ALARM) {
    await ensureStorageLoaded();
    // Check if any open tab needs redirect
    await checkAllTabsForBlocks();
    // Update active tab badge
    updateBadgeForCurrentTab();
  } else if (alarm.name === PRUNE_ALARM) {
    await pruneOldUsage();
  }
});

/**
 * Alarms must not rely on onInstalled alone: Chrome clears alarms on browser
 * restart, so without this the once-a-minute enforcement tick silently stops after a restart.
 */
async function ensureAlarms() {
  try {
    if (!(await chrome.alarms.get(TICKER_ALARM))) {
      chrome.alarms.create(TICKER_ALARM, { periodInMinutes: 1 });
    }
    if (!(await chrome.alarms.get(PRUNE_ALARM))) {
      chrome.alarms.create(PRUNE_ALARM, { delayInMinutes: 5, periodInMinutes: 24 * 60 });
    }
  } catch (e) {
    console.warn("FocusGuard ensureAlarms:", e);
  }
}

// 5. Message listener from popup, options, block page, content script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Use async handler pattern
  (async () => {
    try {
      await ensureStorageLoaded();

      switch (message.action) {
        // Instant check called at document_start by content.js
        case "resolveActiveSiteForBlock": {
          await ensureStorageLoaded();
          const active = await getActiveBrowserTab();
          const tabId = active.id;
          const tabUrl = active.url || "";

          if (tabUrl && isBrowserPrivilegedTabUrl(tabUrl)) {
            sendResponse({
              error:
                "Cannot block the new tab page or browser system pages. Open the website you want to block, then try again."
            });
            break;
          }

          const domain = await resolveBlockTargetDomain(
            tabUrl || message.urlHint || message.domainHint || message.domain || "",
            tabId
          );
          if (!domain) {
            sendResponse({
              error:
                "Could not detect this page. Click the website tab, then open FocusGuard and try again."
            });
            break;
          }
          sendResponse({ domain, tabId, tabUrl });
          break;
        }

        case "resolveBlockPageDomain": {
          await ensureStorageLoaded();
          let display = await resolveBlockPageDisplayDomain(
            message.domain || "",
            message.sourceUrl || ""
          );
          if (isPlaceholderDomain(display)) display = "This website";
          sendResponse({ domain: display });
          break;
        }

        case "checkStatus": {
          if (sender.tab) {
            const reported = message.url || sender.tab.url || "";
            if (sender.tab.id != null && isHttpPageUrl(reported)) {
              rememberTabPageUrl(sender.tab.id, reported);
            }
            await rememberUserHttpTab(sender.tab, reported);
          }
          let targetUrl = message.url || "";
          if (message.tabId != null) {
            try {
              const tab = await chrome.tabs.get(message.tabId);
              const tabUrl = await resolveTabUrl(tab);
              if (isHttpPageUrl(tabUrl)) targetUrl = tabUrl;
            } catch (e) {}
          }
          const status = await evaluateDomainStatus(targetUrl || message.url);
          if (status.blocked) {
            status.blockUrl = getBlockPageUrl(
              status.domain,
              status.reason,
              status.reasonText,
              status.resetTimestamp || status.unblockTimestamp,
              status.allowPause,
              targetUrl
            );
          }
          sendResponse(status);
          break;
        }

        // Active browsing heartbeat sent every 2s by content.js
        case "heartbeat": {
          if (sender.tab) {
            const reported = message.url || sender.tab.url || "";
            if (sender.tab.id != null && isHttpPageUrl(reported)) {
              rememberTabPageUrl(sender.tab.id, reported);
            }
            await rememberUserHttpTab(sender.tab, reported);
          }
          const domain = normalizeDomain(message.domain);
          // Never trust the page: clamp so a bad/compromised page cannot inflate or negate usage.
          const elapsed = Math.min(Math.max(Number(message.elapsedSeconds) || 2, 0), 10);
          await recordUsageTime(domain, elapsed);

          // Re-evaluate status after incrementing usage
          const tabSourceUrl = sender.tab ? await resolveTabUrl(sender.tab) : "";
          const status = await evaluateDomainStatus(tabSourceUrl || domain);
          if (status.blocked) {
            status.blockUrl = getBlockPageUrl(
              status.domain,
              status.reason,
              status.reasonText,
              status.resetTimestamp || status.unblockTimestamp,
              status.allowPause,
              tabSourceUrl || domain
            );
            // Also redirect tab directly if sender tab is known
            if (sender.tab && sender.tab.id) {
              chrome.tabs.update(sender.tab.id, { url: status.blockUrl });
            }
          }

          updateBadgeForCurrentTab();
          // 0 disables warning toasts entirely (options: "warn before limit" unchecked)
          status.warningSeconds = Math.max(0, Number(cachedSettings.warningMinutes) || 0) * 60;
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
            message.allowPause,
            message.tabId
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
        case "getPopupTabContext": {
          const resolved = await resolveTabForPopup(message);
          sendResponse(resolved);
          break;
        }

        case "getPopupData": {
          const resolved = await resolveTabForPopup(message);
          let tabUrl = resolved.url || "";
          let tabId = resolved.id != null ? resolved.id : null;

          let status;
          if (tabUrl && isBrowserPrivilegedTabUrl(tabUrl)) {
            status = await evaluateDomainStatus(tabUrl);
          } else if (!tabUrl || !isHttpPageUrl(tabUrl)) {
            status = { monitored: false, blocked: false, isInternal: false, domain: "" };
          } else {
            status = await evaluateDomainStatus(tabUrl);
          }
          const allRules = cachedRules;
          const usageStoreKey = `usage_${getDateKey()}`;
          const todayUsageRaw = await storageLocalGet(usageStoreKey);
          sendResponse({
            tabUrl,
            tabId,
            currentSite: status,
            rules: allRules,
            settings: cachedSettings,
            todayUsage: todayUsageRaw[usageStoreKey] || {}
          });
          break;
        }

        // Save updated rules from options page
        case "saveRules": {
          const incoming = (Array.isArray(message.rules) ? message.rules : []).filter(
            (r) => r && !isInternalOrSystemTarget(r.domain) && !isPlaceholderDomain(r.domain)
          );
          assertStrictLocksRespected(cachedRules, incoming);
          cachedRules = incoming;
          await chrome.storage.local.set({ rules: cachedRules });
          storageInitPromise = Promise.resolve({ rules: cachedRules, settings: cachedSettings });
          await enforceBlockAcrossOpenTabs();
          updateBadgeForCurrentTab();
          sendResponse({ success: true });
          break;
        }

        // Save settings from options page
        case "saveSettings": {
          const nextSettings = { ...cachedSettings, ...(message.settings || {}) };
          // Turning the strict lock off mid-block would defeat every locked rule.
          if (cachedSettings.strictModeLock && !nextSettings.strictModeLock) {
            const locked = cachedRules.find(isStrictLockedNow);
            if (locked) {
              throw new Error(
                `Strict Mode is active: the strict lock cannot be turned off while ${normalizeDomain(locked.domain)} is locked.`
              );
            }
          }
          cachedSettings = nextSettings;
          await chrome.storage.local.set({ settings: cachedSettings });
          storageInitPromise = Promise.resolve({ rules: cachedRules, settings: cachedSettings });
          sendResponse({ success: true });
          break;
        }

        // Get options page data
        case "getOptionsData": {
          const dateKey = getDateKey();
          const storeKey = `usage_${dateKey}`;
          const usageData = await storageLocalGet(storeKey);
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
  await ensureAlarms();
  // Tabs opened before install/update have no content script until reload; enforce right away.
  await checkAllTabsForBlocks();
  updateBadgeForCurrentTab();
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureStorageLoaded();
  await ensureAlarms();
  await checkAllTabsForBlocks();
  updateBadgeForCurrentTab();
});

async function captureForegroundFromOpenWindows() {
  try {
    await getSelectedNormalTab();
  } catch (e) {
    console.warn("FocusGuard captureForeground:", e);
  }
}

// Runs on every worker start (including wake-ups). Snapshot the selected tab before any
// toolbar popup can steal focus, and make sure the alarms exist.
ensureStorageLoaded()
  .then(() => ensureAlarms())
  .then(() => captureForegroundFromOpenWindows());
