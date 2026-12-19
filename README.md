# ZeroRetro

Zero accounts, zero databases, zero stored data — a simple team retrospective board synced peer-to-peer via WebRTC.

**Live app:** https://alecaputo13.github.io/zeroretro/

## Features

- **Instant boards:** Create a new board or join with a shareable `#room-id` link or code.
- **Three columns:** *Went Well*, *To Improve*, and *Action Items*.
- **Real-time P2P sync:** Powered by WebRTC (`trystero`) with DTLS end-to-end encryption — no backend server or database required.
- **Ephemeral by design:** Nothing is stored on a server; local browser cache automatically expires after 6 hours.
- **Retro essentials:** Show/hide cards & author names, ownership transfer & claim, retro timer with `+1m`, Ready check, emoji reactions, card grouping, background SomaFM radio, Clear board, Auto/Light/Dark theme, and one-click Markdown export.

## Local Development

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```
