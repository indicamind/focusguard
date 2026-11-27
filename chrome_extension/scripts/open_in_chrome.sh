#!/bin/bash
# FocusGuard - Quick Launcher for Chrome (Manifest V3)

EXTENSION_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "=========================================================="
echo "🛡️  FocusGuard — Chrome Extension Loader"
echo "=========================================================="
echo ""
echo "Extension folder: ${EXTENSION_DIR}"
echo ""
echo "1. Open Chrome and go to: chrome://extensions"
echo "2. Turn on 'Developer mode' (top-right)."
echo "3. Click 'Load unpacked' and select the folder above."
echo "4. (Recommended) Open FocusGuard's 'Details' and enable 'Allow in Incognito' —"
echo "   otherwise private windows are not covered by your rules."
echo ""
echo "Opening Chrome's extensions page and the folder now..."

open -a "Google Chrome" "chrome://extensions" 2>/dev/null || true
open "${EXTENSION_DIR}"
