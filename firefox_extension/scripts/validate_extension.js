/**
 * FocusGuard Extension Validator & Test Suite
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const rootDir = path.resolve(__dirname, '..');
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

console.log("=== 1. Validating manifest.json ===");
const manifestPath = path.join(rootDir, 'manifest.json');
assert(fs.existsSync(manifestPath), "manifest.json exists");

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
assert(manifest.manifest_version === 2, "Manifest version is 2 (Firefox background.scripts)");
assert(manifest.name && manifest.name.length > 0, "Extension has name");
assert(manifest.version === "1.0.16", "Extension has version");
assert(
  manifest.browser_specific_settings &&
    manifest.browser_specific_settings.gecko &&
    manifest.browser_specific_settings.gecko.data_collection_permissions &&
    Array.isArray(manifest.browser_specific_settings.gecko.data_collection_permissions.required) &&
    manifest.browser_specific_settings.gecko.data_collection_permissions.required.includes("none"),
  "Gecko data_collection_permissions declares no off-device collection"
);
assert(
  manifest.background &&
    Array.isArray(manifest.background.scripts) &&
    manifest.background.scripts.includes("background.js"),
  "Background scripts configured"
);
const actionBlock = manifest.browser_action || manifest.action;
assert(actionBlock && actionBlock.default_popup === "popup.html", "Browser action popup configured");
assert(manifest.options_ui && manifest.options_ui.page === "options.html", "Options page configured");
assert(manifest.content_scripts && manifest.content_scripts.length > 0, "Content scripts configured");
assert(manifest.permissions.includes("storage"), "Storage permission present");
assert(manifest.permissions.includes("alarms"), "Alarms permission present");
assert(manifest.permissions.includes("tabs"), "Tabs permission present");
assert(manifest.permissions.includes("webNavigation"), "webNavigation permission present");
assert(!manifest.permissions.includes("notifications"), "Unused 'notifications' permission is not requested");
assert(!manifest.permissions.includes("activeTab"), "Redundant 'activeTab' permission is not requested (<all_urls> covers it)");
assert(
  !manifest.permissions.includes("windows"),
  "Firefox manifest must not declare invalid \"windows\" permission (use tabs)"
);
const hasHostAccess =
  (manifest.host_permissions && manifest.host_permissions.length > 0) ||
  manifest.permissions.includes("<all_urls>");
assert(hasHostAccess, "Host permissions configured");

console.log("\n=== 2. Validating File References & Icons ===");
const requiredFiles = [
  'background.js',
  'content.js',
  'popup.html',
  'popup.css',
  'popup.js',
  'block.html',
  'block.css',
  'block.js',
  'options.html',
  'options.css',
  'options.js',
  'version.js',
  'icons/icon-16.png',
  'icons/icon-32.png',
  'icons/icon-48.png',
  'icons/icon-64.png',
  'icons/icon-128.png',
  'icons/icon.svg'
];

requiredFiles.forEach(file => {
  const filePath = path.join(rootDir, file);
  assert(fs.existsSync(filePath), `File exists: ${file}`);
  const stats = fs.statSync(filePath);
  assert(stats.size > 0, `File not empty: ${file} (${stats.size} bytes)`);
});

console.log("\n=== 3. Syntax Verification of JavaScript Files ===");
const jsFiles = ['background.js', 'content.js', 'popup.js', 'block.js', 'options.js'];
jsFiles.forEach(jsFile => {
  const code = fs.readFileSync(path.join(rootDir, jsFile), 'utf8');
  try {
    new vm.Script(code);
    assert(true, `JavaScript syntax valid: ${jsFile}`);
    assert(!/\.innerHTML\s*=/.test(code), `${jsFile} does not assign innerHTML`);
  } catch (e) {
    assert(false, `Syntax error in ${jsFile}: ${e.message}`);
  }
});

const backgroundSource = fs.readFileSync(path.join(rootDir, 'background.js'), 'utf8');
assert(
  backgroundSource.includes("async function getSelectedNormalTab"),
  "Selected-tab lookup is present"
);
assert(
  /async function resolveTabForPopup[\s\S]*?getSelectedNormalTab\(/.test(backgroundSource) &&
    !/async function resolveTabForPopup[\s\S]*?lastUserHttpTab/.test(backgroundSource),
  "Popup uses only the selected tab, not a background tab"
);

console.log("\n=== 4. Unit Testing Core Logic Functions ===");
// Test domain normalization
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
    if (hostname.startsWith("www.") && hostname.length > 4) hostname = hostname.substring(4);
    if (hostname.startsWith("m.") && hostname.split(".").length > 2) hostname = hostname.substring(2);
    if (hostname.includes(":")) hostname = hostname.split(":")[0];
    return hostname;
  } catch (e) {
    return urlOrDomain.toLowerCase().trim();
  }
}

assert(normalizeDomain("https://www.youtube.com/watch?v=123") === "youtube.com", "Normalizes YouTube URL");
assert(normalizeDomain("http://m.reddit.com/r/technology") === "reddit.com", "Normalizes mobile Reddit URL");
assert(normalizeDomain("https://music.youtube.com") === "music.youtube.com", "Preserves music subdomain");
assert(normalizeDomain("https://www.music.youtube.com") === "music.youtube.com", "Strips www from music subdomain");
assert(normalizeDomain("instagram.com") === "instagram.com", "Handles bare domain");
assert(normalizeDomain("sub.domain.x.com:8080/path") === "sub.domain.x.com", "Strips port and path");

function matchesRuleDomain(targetDomain, ruleDomain) {
  const normTarget = normalizeDomain(targetDomain);
  const normRule = normalizeDomain(ruleDomain);
  if (!normTarget || !normRule) return false;
  if (normTarget === normRule) return true;
  if (normRule.startsWith("*.")) {
    const rootDomain = normRule.slice(2);
    if (normTarget === rootDomain || normTarget.endsWith("." + rootDomain)) {
      return true;
    }
  }
  return false;
}

assert(matchesRuleDomain("youtube.com", "youtube.com") === true, "Exact domain matches");
assert(matchesRuleDomain("www.youtube.com", "youtube.com") === true, "www subdomain matches root domain");
assert(matchesRuleDomain("https://www.youtube.com/watch?v=1", "youtube.com") === true, "Full URL matches root domain");
assert(matchesRuleDomain("https://music.youtube.com", "youtube.com") === false, "music.youtube.com is treated as different than youtube.com");
assert(matchesRuleDomain("music.youtube.com", "youtube.com") === false, "music subdomain does not match youtube.com rule");
assert(matchesRuleDomain("youtube.com", "music.youtube.com") === false, "youtube.com does not match music.youtube.com rule");
assert(matchesRuleDomain("https://music.youtube.com/watch", "music.youtube.com") === true, "music.youtube.com URL matches music.youtube.com rule");
assert(matchesRuleDomain("www.music.youtube.com", "music.youtube.com") === true, "www.music.youtube.com matches music.youtube.com rule");
assert(matchesRuleDomain("music.youtube.com", "*.youtube.com") === true, "Wildcard *.youtube.com matches music.youtube.com");
assert(matchesRuleDomain("notyoutube.com", "youtube.com") === false, "Different domain does not match");
assert(matchesRuleDomain("myyoutube.com", "youtube.com") === false, "Substring domain does not match");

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
    s.includes("options.html") ||
    s.includes("block.html") ||
    s.includes("popup.html")
  ) {
    return true;
  }
  const norm = normalizeDomain(s);
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (uuidPattern.test(norm) || uuidPattern.test(s)) return true;
  return false;
}

assert(isInternalOrSystemTarget("safari-web-extension://AAAE7A02-EF94-46C8-9084-AFD94029A4D3/options.html") === true, "Identifies Safari extension options page as internal");
assert(isInternalOrSystemTarget("AAAE7A02-EF94-46C8-9084-AFD94029A4D3") === true, "Identifies extension UUID host as internal");
assert(isInternalOrSystemTarget("about:blank") === true, "Identifies about:blank as internal");
assert(isInternalOrSystemTarget("youtube.com") === false, "Permits external website youtube.com");
assert(isInternalOrSystemTarget("https://docs.google.com/document") === false, "Permits external website docs.google.com");

console.log("\n=== 5. Unit Testing Block Extension Logic ===");
function calculateNewUntil(now, existingUntil, passedResetTimestamp, additionalMinutes) {
  let baseTimestamp = now;
  if (existingUntil && existingUntil > baseTimestamp) {
    baseTimestamp = existingUntil;
  }
  if (passedResetTimestamp) {
    const passedTs = parseInt(passedResetTimestamp, 10);
    if (!isNaN(passedTs) && passedTs > baseTimestamp) {
      baseTimestamp = passedTs;
    }
  }

  if (additionalMinutes === "until_midnight") {
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    return midnight.getTime();
  }

  const mins = parseInt(additionalMinutes, 10) || 30;
  return baseTimestamp + (mins * 60 * 1000);
}

const mockNow = 1700000000000;
const mockExisting = 1700000600000; // 10 min from now
const mockPassedReset = 1700001200000; // 20 min from now

// Test 1: Extend from existing timed block
assert(
  calculateNewUntil(mockNow, mockExisting, null, "15") === mockExisting + (15 * 60 * 1000),
  "Extends +15m beyond existing timed block end timestamp"
);

// Test 2: Extend from passed reset timestamp (e.g. from hourly limit reset)
assert(
  calculateNewUntil(mockNow, null, mockPassedReset, "30") === mockPassedReset + (30 * 60 * 1000),
  "Extends +30m beyond passed hourly reset timestamp"
);

// Test 3: Extend from largest timestamp when both exist
assert(
  calculateNewUntil(mockNow, mockExisting, mockPassedReset, "60") === mockPassedReset + (60 * 60 * 1000),
  "Extends +1h beyond largest active timestamp"
);

// Test 4: Custom duration in minutes (e.g. 4 hours = 240 mins)
assert(
  calculateNewUntil(mockNow, mockExisting, null, 240) === mockExisting + (240 * 60 * 1000),
  "Extends custom duration (+4 hours) accurately"
);

console.log("\n=== 6. Unit Testing Hard Block Conversion ===");
function convertRuleToHardBlock(rules, domain) {
  const norm = normalizeDomain(domain);
  const rule = rules.find(r => normalizeDomain(r.domain) === norm || matchesRuleDomain(norm, r.domain));
  if (rule) {
    rule.allowPause = false;
    delete rule.pauseUntil;
    return { success: true, rule };
  }
  return { success: false };
}

const testRules = [
  { id: "1", domain: "linkedin.com", allowPause: true, pauseUntil: 1700000000000 },
  { id: "2", domain: "youtube.com", allowPause: false }
];

const convertRes = convertRuleToHardBlock(testRules, "linkedin.com");
assert(convertRes.success === true, "Finds and updates flexible rule");
assert(testRules[0].allowPause === false, "Sets allowPause to false (Hard Block)");
assert(testRules[0].pauseUntil === undefined, "Removes any active pause session");

console.log(`\n========================================`);
console.log(`Test Results: ${passedCount} / ${testCount} tests passed.`);
console.log(`========================================\n`);

if (passedCount !== testCount) {
  process.exit(1);
}
