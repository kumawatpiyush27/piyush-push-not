# SmartPush Redesign — Handoff for Claude Code / Antigravity

This folder is a complete design handoff for rebuilding the Retner SmartPush store-admin dashboard.

```
smartpush-redesign/
├── README.md                  ← you are here
├── DESIGN.md                  ← full design spec (brand rules, tokens, components, pages, data mapping)
├── CLAUDE.md                  ← auto-read by Claude Code
├── AGENTS.md                  ← auto-read by Antigravity / other agents
├── IMPLEMENTATION_PROMPT.md   ← copy-paste prompt to start the build
├── tokens/
│   ├── tokens.css             ← CSS variables (colours, gradients, radius, fonts)
│   ├── tokens.json            ← same tokens as JSON
│   └── tailwind.config.js     ← Tailwind theme extension
├── prototype/                 ← working HTML reference (open index.html in a browser)
│   ├── index.html
│   ├── styles.css
│   ├── app.js                 ← all 11 pages, hash routing (#home, #campaigns, …)
│   └── assets/
│       ├── icons/             ← 13 Retner 3D icons (PNG, transparent)
│       └── fonts/             ← Newsreader + Geist (variable woff2, OFL)
└── screens/
    ├── desktop/               ← 12 screens at 1440px (2× retina)
    └── mobile/                ← 23 screens at iPhone 13 size
```

## How to use

### Claude Code
1. Copy this whole `smartpush-redesign/` folder into the root of your SmartPush repo (e.g. `/design/smartpush-redesign`).
2. Open the repo in Claude Code.
3. Paste the prompt from `IMPLEMENTATION_PROMPT.md`.
4. Claude Code reads `CLAUDE.md` → `DESIGN.md`, looks at `screens/` and `prototype/`, then rebuilds page by page.

### Antigravity
1. Add the `smartpush-redesign/` folder to your workspace (same place in the repo).
2. Antigravity picks up `AGENTS.md` as workspace rules.
3. Start a new agent task with the prompt from `IMPLEMENTATION_PROMPT.md`.
4. Ask it to verify each page in the built-in browser against the matching screenshot in `screens/`.

## Preview the design locally
Open `prototype/index.html` in Chrome. Use the sidebar to move between pages; resize the window below 900px to see the mobile layout. Add `?cmd=1` to the URL to see the ⌘K palette.
