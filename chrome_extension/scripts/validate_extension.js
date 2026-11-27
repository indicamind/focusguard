/**
 * FocusGuard (Chrome, MV3) — validator & test suite.
 *
 * Unlike a copy-the-functions-into-the-test approach, this loads the REAL background.js into a
 * sandbox with a mock `chrome` API, so the tests exercise exactly what ships.
 *
 *   node scripts/validate_extension.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const rootDir = path.resolve(__dirname, "..");
let testCount = 0;
let passedCount = 0;

function assert(condition, message) {
  testCount++;
  if (condition) {
    console.log(`  ✓ ${message}`);
    passedCount++;
  } else {
    console.error(`  ✗ FAIL: ${message}`);
    process.exitCode = 1;
  }
}

async function main() {
  // -------------------------------------------------------------------------
  console.log("=== 1. manifest.json (Manifest V3) ===");
  const manifestPath = path.join(rootDir, "manifest.json");
  assert(fs.existsSync(manifestPath), "manifest.json exists");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert(manifest.manifest_version === 3, "manifest_version is 3");
  assert(manifest.background && manifest.background.service_worker === "background.js", "Service worker configured");
  assert(!manifest.background.persistent && !manifest.background.scripts, "No MV2 background keys");
  assert(!manifest.browser_action && manifest.action && manifest.action.default_popup === "popup.html", "MV3 action popup configured");
  assert(!manifest.browser_specific_settings, "No Firefox-only browser_specific_settings");
  assert(manifest.options_ui && manifest.options_ui.page === "options.html", "Options page configured");
  assert(manifest.content_scripts && manifest.content_scripts.length > 0, "Content scripts configured");
  for (const perm of ["storage", "alarms", "tabs", "webNavigation", "scripting"]) {
    assert(manifest.permissions.includes(perm), `Permission present: ${perm}`);
  }
  assert(!manifest.permissions.includes("<all_urls>"), "<all_urls> is not in permissions (MV3 uses host_permissions)");
  assert(!manifest.permissions.includes("notifications"), "Unused 'notifications' permission is not requested");
  assert(!manifest.permissions.includes("activeTab"), "Redundant 'activeTab' permission is not requested");
  assert(
    Array.isArray(manifest.host_permissions) && manifest.host_permissions.includes("https://*/*"),
    "host_permissions configured"
  );
  const war = manifest.web_accessible_resources || [];
  assert(
    war.length > 0 && war.every((e) => typeof e === "object" && Array.isArray(e.resources) && Array.isArray(e.matches)),
    "web_accessible_resources uses MV3 object form"
  );
  assert(
    war.flatMap((e) => e.resources).join(",") === "block.html",
    "Only block.html is web-accessible (minimal fingerprinting surface)"
  );

  // -------------------------------------------------------------------------
  console.log("\n=== 2. Files, icons & manifest references ===");
  const required = [
    "background.js", "content.js", "popup.html", "popup.css", "popup.js",
    "block.html", "block.css", "block.js", "options.html", "options.css", "options.js", "version.js",
    "icons/icon-16.png", "icons/icon-32.png", "icons/icon-48.png", "icons/icon-64.png", "icons/icon-128.png", "icons/icon.svg",
  ];
  for (const file of required) {
    const full = path.join(rootDir, file);
    assert(fs.existsSync(full) && fs.statSync(full).size > 0, `File exists and is non-empty: ${file}`);
  }
  for (const html of ["popup.html", "options.html", "block.html"]) {
    const src = fs.readFileSync(path.join(rootDir, html), "utf8");
    const refs = [...src.matchAll(/(?:src|href)="([^"#?]+\.(?:js|css|png|svg))"/g)].map((m) => m[1]);
    const missing = refs.filter((r) => !/^https?:/.test(r) && !fs.existsSync(path.join(rootDir, r)));
    assert(missing.length === 0, `${html}: all referenced assets exist${missing.length ? " (missing: " + missing.join(", ") + ")" : ""}`);
    assert(!/<script(?![^>]*\bsrc=)[^>]*>[^<]/.test(src), `${html}: no inline <script> (MV3 CSP)`);
    assert(!/\son[a-z]+="/i.test(src), `${html}: no inline event handlers (MV3 CSP)`);
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 3. JavaScript syntax & MV3 hygiene ===");
  for (const f of ["background.js", "content.js", "popup.js", "block.js", "options.js", "version.js"]) {
    const code = fs.readFileSync(path.join(rootDir, f), "utf8");
    try {
      new vm.Script(code);
      assert(true, `Syntax valid: ${f}`);
    } catch (e) {
      assert(false, `Syntax error in ${f}: ${e.message}`);
    }
    assert(!/\.innerHTML\s*=/.test(code), `${f} does not assign innerHTML`);
    assert(!/\beval\(|new Function\(/.test(code), `${f} does not use eval/new Function`);
  }
  const bgSrc = fs.readFileSync(path.join(rootDir, "background.js"), "utf8");
  assert(!/chrome\.browserAction|chrome\.tabs\.executeScript/.test(bgSrc), "background.js uses no MV2-only APIs");
  const bgNoComments = bgSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  assert(!/\bwindow\.|\bdocument\.|\blocalStorage\b|\bnew Audio\b/.test(bgNoComments), "background.js uses no DOM/window APIs (service worker)");
  assert(!/Firefox/.test(bgSrc), "background.js has no Firefox-specific wording");

  // -------------------------------------------------------------------------
  console.log("\n=== 4. Loading the real background.js in a mock-chrome sandbox ===");
  const EXT_ID = "abcdefghijklmnopabcdefghijklmnop";
  const local = {};
  const session = {};
  const listeners = {};
  const storageArea = (store) => ({
    async get(keys) {
      if (keys == null) return JSON.parse(JSON.stringify(store));
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      // Yield so concurrent callers genuinely interleave (exposes lost-update races).
      await new Promise((r) => setImmediate(r));
      for (const k of list) if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
      return out;
    },
    async set(obj) {
      await new Promise((r) => setImmediate(r));
      for (const [k, v] of Object.entries(obj)) store[k] = JSON.parse(JSON.stringify(v));
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
    },
  });
  const ev = (name) => ({ addListener: (fn) => { (listeners[name] = listeners[name] || []).push(fn); } });
  const badge = [];
  const alarms = {};
  const chromeMock = {
    runtime: {
      id: EXT_ID,
      getURL: (p) => `chrome-extension://${EXT_ID}/${p || ""}`,
      getManifest: () => manifest,
      onMessage: ev("runtime.onMessage"),
      onInstalled: ev("runtime.onInstalled"),
      onStartup: ev("runtime.onStartup"),
      lastError: undefined,
    },
    storage: { local: storageArea(local), session: storageArea(session) },
    alarms: {
      onAlarm: ev("alarms.onAlarm"),
      get: async (n) => alarms[n],
      create: (n, info) => { alarms[n] = { name: n, ...info }; },
    },
    tabs: {
      onUpdated: ev("tabs.onUpdated"), onCreated: ev("tabs.onCreated"),
      onActivated: ev("tabs.onActivated"), onRemoved: ev("tabs.onRemoved"),
      query: async () => [], get: async () => { throw new Error("no tab"); },
      update: async () => ({}), sendMessage: async () => ({}),
    },
    windows: {
      WINDOW_ID_NONE: -1, onFocusChanged: ev("windows.onFocusChanged"),
      getAll: async () => [], get: async () => ({ type: "normal" }),
    },
    webNavigation: {
      onBeforeNavigate: ev("webNavigation.onBeforeNavigate"),
      onCommitted: ev("webNavigation.onCommitted"),
      getAllFrames: (_o, cb) => cb([]),
    },
    action: { setBadgeText: (o) => badge.push(o), setBadgeBackgroundColor: () => {} },
    scripting: { executeScript: async () => [] },
  };
  const sandbox = { chrome: chromeMock, console, setTimeout, clearTimeout, setImmediate, URL, URLSearchParams, Promise, Date, Math, JSON, Object, Array, Map, Set, Number, String, Error, RegExp };
  vm.createContext(sandbox);
  try {
    vm.runInContext(bgSrc, sandbox, { filename: "background.js" });
    assert(true, "background.js evaluates in a service-worker-like sandbox");
  } catch (e) {
    assert(false, `background.js failed to evaluate: ${e.message}`);
    return;
  }
  const run = (code) => vm.runInContext(code, sandbox);
  await run("ensureStorageLoaded()");
  await new Promise((r) => setTimeout(r, 400)); // let startup chain (alarms, snapshot) finish

  for (const evt of [
    "tabs.onUpdated", "tabs.onCreated", "tabs.onActivated", "tabs.onRemoved", "windows.onFocusChanged",
    "alarms.onAlarm", "runtime.onMessage", "runtime.onInstalled", "runtime.onStartup",
    "webNavigation.onBeforeNavigate", "webNavigation.onCommitted",
  ]) {
    assert((listeners[evt] || []).length === 1, `Listener registered synchronously at top level: ${evt}`);
  }
  assert(alarms.focusguard_ticker && alarms.focusguard_ticker.periodInMinutes === 1, "Ticker alarm is (re)created on every worker start");
  assert(!!alarms.focusguard_prune, "Usage-prune alarm created");

  // -------------------------------------------------------------------------
  console.log("\n=== 5. Domain normalization & matching ===");
  const norm = (u) => run(`normalizeDomain(${JSON.stringify(u)})`);
  const match = (t, r) => run(`matchesRuleDomain(${JSON.stringify(t)}, ${JSON.stringify(r)})`);
  assert(norm("https://www.youtube.com/watch?v=123") === "youtube.com", "Normalizes YouTube URL");
  assert(norm("http://m.reddit.com/r/technology") === "reddit.com", "Normalizes mobile Reddit URL");
  assert(norm("https://music.youtube.com") === "music.youtube.com", "Preserves music subdomain");
  assert(norm("sub.domain.x.com:8080/path") === "sub.domain.x.com", "Strips port and path");
  assert(match("www.youtube.com", "youtube.com") === true, "www matches root rule");
  assert(match("music.youtube.com", "youtube.com") === false, "Subdomain is a distinct site");
  assert(match("music.youtube.com", "*.youtube.com") === true, "Wildcard matches subdomain");
  assert(match("youtube.com", "*.youtube.com") === true, "Wildcard matches apex");
  assert(match("notyoutube.com", "youtube.com") === false, "Different domain does not match");
  assert(match("myyoutube.com", "*.youtube.com") === false, "Wildcard does not match substring domains");

  // -------------------------------------------------------------------------
  console.log("\n=== 6. Internal-page detection (incl. substring-bypass regression) ===");
  const internal = (u) => run(`isInternalOrSystemTarget(${JSON.stringify(u)})`);
  assert(internal(`chrome-extension://${EXT_ID}/options.html`) === true, "Own options page is internal");
  assert(internal(`chrome-extension://${EXT_ID}/block.html?domain=x.com`) === true, "Own block page is internal");
  assert(internal("chrome://newtab/") === true, "chrome://newtab is internal");
  assert(internal("chrome://extensions") === true, "chrome://extensions is internal");
  assert(internal("about:blank") === true, "about:blank is internal");
  assert(internal("devtools://devtools/bundled/inspector.html") === true, "devtools:// is internal");
  assert(internal(EXT_ID) === true, "Extension-ID host is internal");
  assert(internal("https://youtube.com/") === false, "Normal site is not internal");
  assert(internal("https://docs.google.com/document") === false, "docs.google.com is not internal");
  assert(internal("https://youtube.com/watch?next=block.html") === false, "REGRESSION: URL containing 'block.html' is NOT exempt");
  assert(internal("https://example.com/options.html") === false, "REGRESSION: URL containing 'options.html' is NOT exempt");
  assert(internal("https://reddit.com/popup.html") === false, "REGRESSION: URL containing 'popup.html' is NOT exempt");

  // -------------------------------------------------------------------------
  console.log("\n=== 7. Rule evaluation ===");
  const setRules = (rules) => { sandbox.__rules = rules; run("cachedRules = __rules"); };
  const status = (u) => run(`evaluateDomainStatus(${JSON.stringify(u)})`);
  const future = Date.now() + 3600e3;

  setRules([{ id: "a", domain: "youtube.com", enabled: true, blockMode: "permanent", allowPause: false }]);
  let st = await status("https://www.youtube.com/watch?next=block.html");
  assert(st.blocked === true && st.reason === "permanent_block", "Permanent block applies even when URL contains 'block.html'");

  setRules([{ id: "a", domain: "youtube.com", enabled: true, blockMode: "limit_only", hourlyLimitMinutes: 1, allowPause: true }]);
  st = await status("https://youtube.com/");
  assert(st.monitored && !st.blocked, "Under hourly limit: not blocked");
  await run('recordUsageTime("youtube.com", 61)');
  st = await status("https://youtube.com/");
  assert(st.blocked === true && st.reason === "hourly_limit", "Over hourly limit: blocked");

  setRules([{ id: "t", domain: "x.com", enabled: true, blockMode: "timed", timedBlockUntil: future, allowPause: false }]);
  st = await status("https://x.com/");
  assert(st.blocked === true && st.reason === "timed_block", "Timed block active");
  setRules([{ id: "t", domain: "x.com", enabled: true, blockMode: "timed", timedBlockUntil: Date.now() - 1000, allowPause: false }]);
  st = await status("https://x.com/");
  assert(st.blocked === false, "Expired timed block no longer blocks");

  // -------------------------------------------------------------------------
  console.log("\n=== 8. Concurrency: usage writes are not lost ===");
  for (const k of Object.keys(local)) if (k.startsWith("usage_")) delete local[k];
  await Promise.all(Array.from({ length: 25 }, () => run('recordUsageTime("race.com", 2)')));
  const usageKey = Object.keys(local).find((k) => k.startsWith("usage_"));
  assert(usageKey && local[usageKey]["race.com"].totalSeconds === 50, "25 concurrent heartbeats × 2s = 50s (no lost updates)");

  setRules([{ id: "p", domain: "pause.com", enabled: true, blockMode: "limit_only", allowPause: true, maxPausesPerDay: 1 }]);
  const pauseResults = await Promise.allSettled([run('applyPause("pause.com", 5)'), run('applyPause("pause.com", 5)')]);
  assert(
    pauseResults.filter((r) => r.status === "fulfilled").length === 1,
    "maxPausesPerDay=1: two simultaneous pause requests → exactly one succeeds"
  );

  // -------------------------------------------------------------------------
  console.log("\n=== 9. Strict Mode is enforced in the service worker ===");
  const locked = { id: "s1", domain: "locked.com", enabled: true, blockMode: "timed", timedBlockUntil: future, allowPause: false };
  const check = (cur, next) => {
    sandbox.__cur = cur; sandbox.__next = next;
    try { run("assertStrictLocksRespected(__cur, __next)"); return true; } catch (e) { return false; }
  };
  setRules([locked]);
  run("cachedSettings.strictModeLock = true");
  assert(check([locked], [locked]) === true, "Unchanged locked rule passes");
  assert(check([locked], []) === false, "Deleting a locked rule is rejected");
  assert(check([locked], [{ ...locked, enabled: false }]) === false, "Disabling a locked rule is rejected");
  assert(check([locked], [{ ...locked, allowPause: true }]) === false, "Making a locked rule pausable is rejected");
  assert(check([locked], [{ ...locked, blockMode: "limit_only" }]) === false, "Changing a locked rule's mode is rejected");
  assert(check([locked], [{ ...locked, timedBlockUntil: Date.now() + 1000 }]) === false, "Shortening a locked block is rejected");
  assert(check([locked], [{ ...locked, timedBlockUntil: future + 3600e3 }]) === true, "Extending a locked block is allowed");
  assert(check([locked], [{ ...locked, hourlyLimitMinutes: 5 }]) === true, "Editing unrelated fields is allowed");
  const loosePausable = { ...locked, id: "s2", allowPause: true };
  assert(check([loosePausable], []) === true, "Pausable (flexible) rules can still be deleted");
  run("cachedSettings.strictModeLock = false");
  assert(check([locked], []) === true, "With strictModeLock off, deletion is allowed");
  run("cachedSettings.strictModeLock = true");

  // saveSettings must not allow switching the lock off mid-block
  const handler = listeners["runtime.onMessage"][0];
  const send = (message) => new Promise((resolve) => handler(message, {}, resolve));
  setRules([locked]);
  let res = await send({ action: "saveSettings", settings: { strictModeLock: false } });
  assert(res && /Strict Mode is active/.test(res.error || ""), "saveSettings cannot disable strict lock during an active strict block");
  setRules([{ ...locked, timedBlockUntil: Date.now() - 1000 }]);
  res = await send({ action: "saveSettings", settings: { strictModeLock: false } });
  assert(res && res.success === true, "saveSettings can disable strict lock when nothing is locked");
  run("cachedSettings.strictModeLock = true");

  setRules([locked]);
  res = await send({ action: "saveRules", rules: [] });
  assert(res && /cannot be removed/.test(res.error || ""), "saveRules message rejects deleting a locked rule");
  assert(run("cachedRules.length") === 1, "…and the in-memory rules are unchanged");

  // -------------------------------------------------------------------------
  console.log("\n=== 10. Heartbeat hardening & warning config ===");
  for (const k of Object.keys(local)) if (k.startsWith("usage_")) delete local[k];
  setRules([{ id: "h", domain: "hb.com", enabled: true, blockMode: "limit_only", dailyLimitMinutes: 100, allowPause: true }]);
  run("cachedSettings.warningMinutes = 3");
  res = await send({ action: "heartbeat", domain: "hb.com", elapsedSeconds: 99999 });
  const hbKey = Object.keys(local).find((k) => k.startsWith("usage_"));
  assert(local[hbKey]["hb.com"].totalSeconds === 10, "elapsedSeconds is clamped to 10s per heartbeat");
  assert(res.warningSeconds === 180, "Heartbeat response carries the configured warning lead time");

  // -------------------------------------------------------------------------
  console.log("\n=== 11. Service-worker state survives restarts ===");
  run('noteForegroundTab(42, 7, "https://example.com/page")');
  await new Promise((r) => setTimeout(r, 400));
  const snap = session.focusguard_session_state;
  assert(snap && snap.foregroundTab.id === 42, "Foreground tab snapshot is mirrored to chrome.storage.session");
  assert(snap && snap.tabPageUrls["42"] && snap.tabPageUrls["42"].url === "https://example.com/page", "Tab URL cache is mirrored to chrome.storage.session");
  // Simulate a cold start: fresh context, same storage.
  const sandbox2 = { ...sandbox };
  vm.createContext(sandbox2);
  vm.runInContext(bgSrc, sandbox2, { filename: "background.js" });
  await vm.runInContext("ensureStorageLoaded()", sandbox2);
  assert(vm.runInContext("foregroundTab.id", sandbox2) === 42, "Cold-started worker restores the foreground tab");
  assert(vm.runInContext('getCachedTabPageUrl(42)', sandbox2) === "https://example.com/page", "Cold-started worker restores cached tab URLs");

  // -------------------------------------------------------------------------
  console.log("\n=== 12. Usage pruning ===");
  const old = new Date(); old.setDate(old.getDate() - 200);
  const oldKey = "usage_" + run(`getDateKey(new Date(${old.getTime()}))`);
  local[oldKey] = { "old.com": { totalSeconds: 5, hours: {}, pausesUsed: 0 } };
  await run("pruneOldUsage()");
  assert(!(oldKey in local), "Usage older than 90 days is pruned");
  assert(Object.keys(local).some((k) => k.startsWith("usage_")), "Recent usage is kept");

  console.log(`\n========================================`);
  console.log(`Test Results: ${passedCount} / ${testCount} tests passed.`);
  console.log(`========================================\n`);
  if (passedCount !== testCount) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
