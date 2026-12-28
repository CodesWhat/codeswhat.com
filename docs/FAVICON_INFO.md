# Favicon information

## Current setup
- `favicon.ico` - Main browser tab icon
- `apple-touch-icon.png` - iOS home screen icon
- `icon-192x192.png` - Android/PWA small icon
- `icon-512x512.png` - Android/PWA large icon

## Dark mode behavior
**Important**: Favicons do NOT automatically invert colors for dark mode. This is a browser limitation.

The icon uses one design for light and dark tabs: a green fill with a black outline.

## Regenerating favicons
The logo source files aren't in the repo, so there is nothing to regenerate from here. To
change the icons, start from a new source image with a transparent background, export
16x16, 32x32 and 48x48 for `favicon.ico`, and replace the PNGs listed above at their
current sizes.

## Color considerations
- The green (#D0FF14) shows up on both light and dark browser tabs
- Avoid pure white or black favicons as they disappear on matching backgrounds
- Current favicon should be visible in all contexts 