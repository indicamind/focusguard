# 🛡️ FocusGuard — Firefox Web Extension
> **Intelligent Website Access Controller, Hourly/Daily Time Limits & Strict Focus Blocker**

FocusGuard is a privacy-focused Firefox Web Extension that helps you regain control of your attention and digital wellbeing. It mirrors the Safari build: regulate website access, enforce hourly and daily time allowances, schedule focus blocks, and choose flexible breaks or strict, unpausable enforcement.

---

## 🌟 Key Features

Same behavior as the Safari extension in `../safari_extension/`:

- Smart domain rules (subdomains, wildcards, quick add from toolbar)
- Hourly and daily time limits with engagement-based tracking
- Timed, scheduled, and permanent blocks
- Flexible pauses vs strict (unpausable) mode
- Block page with countdown, breathing guide, and quotes
- Options dashboard: rules, analytics, backup/restore

---

## 🚀 How to Install in Firefox

This Firefox build uses **Manifest V2** with `background.scripts` (not a service worker), for compatibility when MV3 background workers are disabled in your Firefox build.

### Temporary load (development)

1. Open **Firefox**.
2. In the address bar, go to **`about:debugging#/runtime/this-firefox`**.
3. Click **Load Temporary Add-on…**
4. Select **`manifest.json`** (or any file) inside this folder:
   ```
   /Users/shankar.mukund/focusguard/firefox_extension
   ```
5. When prompted, allow access to websites so rules and time tracking work.

Temporary add-ons are removed when Firefox exits; repeat the steps above to reload.

### Quick helper

```bash
bash scripts/open_in_firefox.sh
```

This prints the steps and opens the extension folder in Finder.

---

## 📁 Project Structure

```
firefox_extension/
├── manifest.json              # MV3 + gecko id in browser_specific_settings
├── background.js              # Service worker: rules, alarms, badges, redirects
├── content.js                 # Instant block, heartbeat, toasts
├── popup.html / popup.js / popup.css
├── block.html / block.js / block.css
├── options.html / options.js / options.css
├── icons/
└── scripts/
    ├── generate_icons.py
    ├── validate_extension.js
    └── open_in_firefox.sh
```

---

## 🧪 Testing & Verification

```bash
node scripts/validate_extension.js
```

---

## ↔️ Safari parity

Source of truth for feature behavior is the sibling **`safari_extension`** project. Shared logic lives in the same JS/HTML/CSS files; Firefox-specific pieces are:

- `browser_specific_settings.gecko` in `manifest.json`
- `moz-extension:` handling in `content.js`
- Firefox reload hints in `block.js`