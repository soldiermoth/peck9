# Design files

- **Live canvas (source of truth):** https://claude.ai/artifact/ET5HGLf6zwnfbuJD3eBWz9
- **Approved direction:** `source/OptCartReal.dc.html` (B2 · Realistic cart), built from `CartReal`, `Card3` and `VideoTile`.
- **Flow (v1 storyboard, older cartoon style):** `Main` (lobby) → `TeeOff` → `YourTurn` → `Watching` → `HoleDone`. Use these for layout and flow only, and restyle them in B2.
- **Rejected options, kept for context:** `OptOrbit` (A), `OptCart` (B, line art), `OptStage` (C), and the cartoon `Cart` / `PlayCard`.

The `.dc.html` files are design-canvas components. Read them for exact sizes, gradients and shadows; they aren't meant to run outside the canvas. Exact values are also collected in `assets/tokens.json`, and the cart geometry is in `assets/cart.svg`.
