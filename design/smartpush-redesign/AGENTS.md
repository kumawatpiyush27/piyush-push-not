# SmartPush redesign — instructions for coding agents (Antigravity, Claude Code)

When working on the SmartPush store-admin UI:
- The design spec is `DESIGN.md` in this folder. Follow it exactly.
- Target visuals are in `screens/desktop/` and `screens/mobile/`; the working reference is `prototype/index.html` (+ `styles.css`, `app.js`).
- Use tokens from `tokens/` and fonts/icons from `prototype/assets/`.
- Keep all existing features, routes and API calls; change only the UI layer.
- All numbers come from real data with one time window per card. Never hard-code prototype sample data.
- Verify each page at 1440px and 390px against the screenshots before moving on.
Start from `IMPLEMENTATION_PROMPT.md`.
