# Recording Guide — Pharos Sponsor Guard v1.1.10

## Technical Setup
- **Resolution:** `1920 × 1080` (16:9)
- **Terminal font:** Monospace (`JetBrains Mono`, `Cascadia Code`, or `Fira Code`), 16–18 pt so all wei values and hashes are legible on a laptop screen.
- **Terminal theme:** High-contrast dark background (`#0b1120` or similar).
- **Window layout:** Clean terminal window only; hide bookmarks, notifications, and unrelated tabs.

## Safety & Honesty Checklist
- Confirm `.env` is **not** open or printed anywhere.
- Confirm **no** private keys or local user paths appear in the prompt (set `PS1='$ '` or `function prompt { "$ " }`).
- Do **not** broadcast any live transactions during recording.
- Keep `[SIMULATED]`, `[HISTORICAL]`, and `[READ-ONLY]` labels clearly visible.

## Pre-Recording Warmup
1. Run `npm ci && npm run build` before starting the screen recorder so dependencies are already installed.
2. Open `docs/assets/fee-attribution-comparison.svg` in a clean browser tab for the 0:00–0:07 opener.
3. Run the exact commands in `docs/demo/DEMO-COMMANDS.md` once to verify pacing.
