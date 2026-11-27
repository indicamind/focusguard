#!/bin/bash
# FocusGuard - Quick Launcher for Safari Web Extension

EXTENSION_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "=========================================================="
echo "🛡️  FocusGuard — Safari Web Extension Loader"
echo "=========================================================="
echo ""
echo "Extension folder: ${EXTENSION_DIR}"
echo ""
echo "Follow these 3 quick steps to load into Safari:"
echo ""
echo "1. In Safari, ensure Web Developer features are enabled:"
echo "   Safari > Settings (⌘,) > Advanced > Check 'Show features for web developers'"
echo ""
echo "2. Add the extension in Safari:"
echo "   Develop menu > 'Add Temporary Extension...'"
echo "   (or Safari > Settings > Developer > 'Add Temporary Extension...')"
echo ""
echo "3. Select this folder in the file picker:"
echo "   ${EXTENSION_DIR}"
echo ""
echo "4. In Safari > Settings > Extensions, ensure FocusGuard is enabled and set to:"
echo "   'Always Allow on All Websites'"
echo ""
echo "Opening extension folder in Finder now..."

# Reveal folder in Finder so the user can easily drag or select it
open "${EXTENSION_DIR}"
