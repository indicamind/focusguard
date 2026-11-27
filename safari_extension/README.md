# 🛡️ FocusGuard — Safari Web Extension
> **Intelligent Website Access Controller, Hourly/Daily Time Limits & Strict Focus Blocker**

FocusGuard is a modern, privacy-focused Safari Web Extension designed to help you regain control of your attention and digital wellbeing. It allows you to regulate website access, enforce precise hourly and daily time allowances, schedule complete focus blocks, and toggle between flexible breaks or strict, unpausable enforcement.

---

## 🌟 Key Features

### 1. 🌐 Smart Website Access Control
- **Precise Domain & Subdomain Separation**: Distinct subdomains (e.g. `music.youtube.com` vs `youtube.com`) are treated independently with separate rules and limits, while standard aliases (`www.`, `m.`) resolve seamlessly. Explicit wildcard matching (`*.youtube.com`) is supported when you want to cover all subdomains.
- **1-Click Toolbar Adding**: Add any site you are currently browsing directly from the extension popup.
- **Rule Management**: Enable, disable, edit, or customize rules individually.

### 2. ⏱️ Hourly & Daily Time Limits
- **Hourly Limits**: Set a maximum allowance per hour (e.g., 10 or 15 minutes). Automatically resets at the start of each new hour.
- **Daily Limits**: Set a maximum daily allowance (e.g., 30 or 60 minutes). Automatically resets at midnight.
- **Dual Meter Tracking**: Real-time progress bars display used vs. remaining time for both hourly and daily quotas.
- **Warning Alerts**: Receive subtle on-screen toasts when you have 2 minutes and 1 minute remaining before restriction kicks in.

### 3. 🚫 Complete Blocking for a Specified Period
- **Quick Focus Sessions**: Instantly block distracting websites for **15 minutes, 30 minutes, 1 hour, 2 hours, 4 hours**, or **until tomorrow morning (8:00 AM)**.
- **Scheduled Time Windows**: Automatically enforce recurring focus blocks (e.g., Monday through Friday, 09:00 to 17:00).
- **Permanent Blacklist**: Completely restrict designated websites 24/7.

### 4. ⏸️ "With or Without Being Able to Pause"
Configure any website rule with your preferred level of discipline:
- **Flexible Mode (Allow Pauses)**:
  - When a block or limit triggers, you can take a **5, 10, or 15-minute breather**.
  - Configure a daily pause allowance (e.g. max 2 or 3 pauses per day to prevent endless delays).
  - An unobtrusive floating pill shows remaining pause time with a 1-click **Resume** button.
- **Strict Mode (Unpausable / No Pause)** 🔒:
  - **Completely removes pause buttons and bypass mechanisms.**
  - The block screen clearly indicates that Strict Mode is locked until the timer expires.
  - Zero bypasses permitted: while an active Strict block is running, unblocking, editing, deleting, or disabling the rule is completely locked until the timer expires.

### 5. 🧘 Calming Block Page & Engagement Tracking
- **Anti-Distraction Screen**: Calming Apple glassmorphism interface featuring an animated live countdown clock until reset or unblock.
- **Mindful Breathing Guide**: Interactive 4-4-4-4 box breathing guide with inspiring productivity quotes to help curb reflexive browsing.
- **True Engagement Tracking**: Only counts time when the tab is visible, focused, and the user has shown recent keyboard/mouse activity (never drains your limits when you step away).

---

## 🚀 How to Install & Run in Safari

Safari on macOS natively supports loading Web Extensions directly from source using the built-in developer features:

### Step 1: Enable Safari Developer Features
1. Open **Safari**.
2. In the top menu bar, go to **Safari > Settings…** (or press `⌘,`).
3. Click on the **Advanced** tab.
4. Check the box at the bottom: **"Show features for web developers"** (or *"Show Develop menu in menu bar"*).

### Step 2: Load the Extension
1. In Safari's menu bar at the top of your screen, click the **Develop** menu (or open **Safari > Settings > Developer**).
2. Click **"Add Temporary Extension…"** (or *"Allow Unsigned Extensions"* if prompted, then *"Add Temporary Extension…"*).
3. In the file dialog, navigate to this folder:
   ```
   /Users/shankar.mukund/focusguard/safari_extension
   ```
4. Select the folder (the directory containing `manifest.json`) and click **Choose**.

### Step 3: Grant Website Permissions
1. Go to **Safari > Settings > Extensions**.
2. Locate **FocusGuard** in the list and ensure its checkbox is **checked**.
3. Under website permissions, choose **"Always Allow on All Websites"** so FocusGuard can monitor your active tabs and enforce your chosen time limits.

*(Note: In Safari, temporary developer extensions remain active until Safari is completely quit or restarted, at which point you can re-add it in 2 clicks via Develop > Add Temporary Extension).*

---

## 📁 Project Structure

```
safari_extension/
├── manifest.json              # WebExtension Manifest V3 specification
├── background.js              # Service worker: time tracking, alarms, rule evaluation, badges
├── content.js                 # Injected content script: instant blocking, engagement heartbeat, toasts
├── popup.html                 # Extension menu popup
├── popup.css                  # Apple dark mode styling for popup
├── popup.js                   # Popup logic: current tab status, meters, quick focus block
├── block.html                 # Full-screen distraction-free block page
├── block.css                  # Calming glassmorphism block screen styles & animations
├── block.js                   # Countdown timer, pause handling, box breathing guide
├── options.html               # Full settings dashboard
├── options.css                # macOS-inspired preferences layout
├── options.js                 # Rule management, analytics charts, strict mode safeguards, backup
├── icons/                     # Crisp icons in 16, 32, 48, 64, 128px + SVG
│   ├── icon-16.png
│   ├── icon-32.png
│   ├── icon-48.png
│   ├── icon-64.png
│   ├── icon-128.png
│   └── icon.svg
├── scripts/
│   ├── generate_icons.py      # Standalone icon generator
│   └── validate_extension.js  # Automated test suite (60 test cases)
└── README.md
```

---

## 🧪 Testing & Verification

An automated verification script is included to validate the manifest, file integrity, and core logic:

```bash
node scripts/validate_extension.js
```

All 60 tests (schema compliance, file completeness, syntax validity, and domain matching math) pass cleanly.
