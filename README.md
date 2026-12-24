# Wardrobe

A phone-friendly wardrobe app that runs entirely in the browser.

- **Snap:** the camera stays open and every photo saves straight away.
- **AI details:** a vision model names each piece and fills in category, colour, season, condition and a keep/donate/repair suggestion.
- **Automatic names:** pieces without a name (taken before you added a key, offline, or after a failed reading) are named the next time the app can reach the AI. Details you typed yourself are kept. *Name it with AI* on a piece gives it a new name.
- **What to wear:** pick the occasion and weather and get up to three outfits made from your own pieces. Pieces marked Donate, Repair or Damaged are left out. Only the text details are sent, not the photos.
- **Shop renders:** an image model turns each photo into a clean product shot on a white background. The original photo is always kept.
- **Decide:** swipe right to keep, left to donate, up to repair.
- **Online sync:** sign in under Settings and your pieces, photos, renders and settings sync across your phones through a private Supabase project (sign-in plus row level security; photos in a private storage bucket). Without signing in, everything stays on the phone (IndexedDB). *Export everything* makes a zip backup and *Restore a backup* brings it back.

## AI key

AI uses your own [OpenRouter](https://openrouter.ai) key. Open Settings (⚙︎) and paste it there. It is stored in your browser's localStorage and is never part of this repository. If you tick *Also keep my OpenRouter key online*, it is also saved in your private online database as plain text.

Default models (changeable in Settings):

- Renders: `google/gemini-3.1-flash-lite-image`, about 4 US cents per image
- Details: `google/gemini-2.5-flash`, a fraction of a cent per photo or outfit request

## Hosting

Served with GitHub Pages from the `main` branch, root folder.
