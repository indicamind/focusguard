#!/bin/bash
# FocusGuard - Quick Launcher for Firefox Web Extension

EXTENSION_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "=========================================================="
echo "🛡️  FocusGuard — Firefox Web Extension Loader"
echo "=========================================================="
echo ""
echo "Extension folder: ${EXTENSION_DIR}"
echo ""
echo "Follow these steps to load into Firefox:"
echo ""
echo "1. Open Firefox and go to: about:debugging#/runtime/this-firefox"
echo ""
echo "2. Click 'Load Temporary Add-on...' and choose any file inside this folder"
echo "   (e.g. manifest.json)"
echo ""
echo "3. Grant permissions when prompted so FocusGuard can monitor tabs on all sites."
echo ""
echo "Note: Temporary add-ons are removed when Firefox quits. Re-load using the steps above."
echo ""
echo "Opening extension folder in Finder now..."

open "${EXTENSION_DIR}"