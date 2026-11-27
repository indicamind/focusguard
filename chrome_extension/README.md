# 🛡️ FocusGuard — Chrome Extension (Manifest V3)
> Website access control, hourly/daily time limits, scheduled focus blocks, and strict (unpausable) mode.

Same feature set as the Firefox and Safari builds in `../firefox_extension/` and `../safari_extension/`:

- Domain rules (exact, `*.wildcard`, quick-add from the toolbar)
- Hourly and daily limits, counted only while the tab is visible, focused and recently used
- Timed, scheduled, and permanent blocks; flexible pauses vs strict mode
- Block page with countdown, breathing guide and quotes
- Options dashboard: rules, analytics, backup/restore

## Install (development)

1. Go to `chrome://extensions` and enable **Developer mode**.
2. **Load unpacked** → select this `chrome_extension/` folder.
3. Recommended: in the extension's **Details**, enable **Allow in Incognito**, otherwise private
   windows are not covered by your rules.

`bash scripts/open_in_chrome.sh` prints these steps and opens the folder.

## Test

```bash
node scripts/validate_extension.js
```

The validator loads the real `background.js` into a sandbox with a mock `chrome` API and checks
manifest validity, domain matching, rule evaluation, concurrency, strict-mode enforcement and
service-worker restart recovery.

## How this build differs from Firefox

| Area | Firefox build | Chrome build |
| --- | --- | --- |
| Manifest | MV2, persistent `background.scripts` | MV3, `service_worker` (killed after ~30s idle) |
| Tab/URL state | in memory | mirrored to `chrome.storage.session`, restored on wake |
| Alarms | created on install only | re-created on every worker start (Chrome drops them on restart) |
| Page URL fallback | `tabs.executeScript` | `scripting.executeScript` |
| Navigation | `onCommitted` | `onBeforeNavigate` (earlier redirect) + `onCommitted` |
| Permissions | includes `notifications`, `activeTab` | dropped (unused / redundant) |

## Fixes included here (vs. the Firefox code this was ported from)

- **Strict-mode bypass via URL text:** any URL containing `block.html`, `options.html` or
  `popup.html` was treated as an internal page and exempt from all rules
  (`https://youtube.com/?x=block.html`). Internal pages are now matched by scheme / own extension URL only.
- **Strict mode enforced in the worker**, not just the options UI: `saveRules` can't delete, disable,
  loosen or shorten a locked rule, and `saveSettings` can't turn the lock off mid-block. The options
  page now shows these rejections instead of silently reporting success.
- **Lost usage updates:** concurrent heartbeats did read-modify-write on the same storage key, so time
  was under-counted. Writes are now serialised; the daily-pause cap check is atomic too.
- **Heartbeat clamp:** per-heartbeat time is capped (a page can't inflate or negate usage).
- **Background tabs no longer poll** every 2.5s (they re-check when they become visible), and content
  scripts stop cleanly after the extension is reloaded instead of throwing "context invalidated".
- **Warning toasts honour the setting** (they were hard-coded to 2 min / 1 min and ignored the toggle)
  and re-arm after a limit resets.
- **Usage data pruned** after 90 days (it previously grew without bound).
- "Take a break" / auto-return now goes back to the exact page, and no longer builds an invalid
  `https://*.site.com` URL for wildcard rules.

## Known limitation

The block-page "sound" setting is not implemented (it never was in the other builds either).
