# Wardrobe

A phone-friendly wardrobe app that runs entirely in the browser.

- **Snap:** the camera stays open and every photo saves straight away.
- **AI details:** a vision model names each piece and fills in category, colour, season, condition and a keep/donate/repair suggestion.
- **Shop renders:** an image model turns each photo into a clean product shot on a white background. The original photo is always kept.
- **Decide:** swipe right to keep, left to donate, up to repair.
- **Your data stays on your phone** (IndexedDB). Use *Export everything* for a zip backup and *Restore a backup* to bring it back.

## AI key

AI uses your own [OpenRouter](https://openrouter.ai) key. Open Settings (⚙︎) and paste it there. It is stored only in your browser's localStorage and is never part of this repository.

Default models (changeable in Settings):

- Renders: `google/gemini-3.1-flash-lite-image`, about 4 US cents per image
- Details: `google/gemini-2.5-flash`, a fraction of a cent per photo

## Hosting

Served with GitHub Pages from the `main` branch, root folder.
