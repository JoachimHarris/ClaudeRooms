# ADR-0012: Design system & brand identity

## Status

Accepted (2026-12-18)

## Context

Through Milestone 8 ClaudeRooms is functionally complete but deliberately looks
"calm/technical/restrained" — a competent internal tool, not a product. The goal
now is a real product that is pleasant to use. A redesign that spans every screen
needs a shared visual language and a brand, or it fragments. This is a
presentation-and-flow decision: it must not change any security, protocol, or
engine behaviour.

## Decision

1. **Brand signature = violet; interactive accent = indigo — on purpose.** The
   brand (wordmark, mark, hero moments) and everything "Claude" are violet
   (`--claude*`). Generic interactive affordances stay a distinct indigo
   (`--accent*`). ClaudeRooms' security story leans on Claude being visually
   unmistakable; collapsing everything to one hue would weaken that, so the two
   meaningful hues are kept and both elevated, rather than merged.

2. **Tokens are the single source of truth**, in `apps/web/src/styles.css`:
   warm-neutral violet-tinted greys, layered surfaces (`--surface`/`-2`/`-3`),
   a type scale (`--text-xs`…`--text-3xl`) + weight tokens, softened radii
   (`--radius-sm`/`--radius`/`--radius-lg`/`--radius-xl`), elevation
   (`--shadow-1`/`-2`/`-3`), focus rings, and motion tokens (`--dur-*`,
   `--ease*`). Light is the default; the two dark blocks
   (`@media (prefers-color-scheme: dark)` and `[data-theme="dark"]`) carry the
   same values and are edited together.

3. **Type: Inter Variable (UI/body) + JetBrains Mono (code & Claude output)**,
   via `@fontsource` packages bundled by Vite — **self-hosted, never a CDN** — so
   the packaged, offline, local-first app (ADR-0010) has no network font
   dependency. The wordmark gets its character from weight + tracking + the mark,
   not a third typeface.

4. **The mark** (`src/components/Brand.tsx`, `public/favicon.svg`) is a rounded
   "room" tile with a chat tail (collaboration) and a four-point spark (Claude),
   in a fixed violet gradient so the logo reads identically in light and dark. It
   is **not** Anthropic branding; the "not affiliated with or endorsed by
   Anthropic" notice stays in the UI.

5. **Invariants the redesign preserves.** No raw HTML rendering of room content
   (CLAUDE.md rule 5) — all content stays text nodes; all motion respects
   `prefers-reduced-motion`; no change to tool gates, the approval/write spine,
   the engine, or the wire protocol. Where a control is restyled or replaced
   (e.g. the composer mode `<select>` → a segmented control) it preserves the
   exact same values and callback contract.

## Consequences

- Every screen can be reworked against one token set, so the app reads as one
  system and light/dark parity is structural.
- Fonts add two bundled dependencies (~no runtime/network cost); the app stays
  fully offline-capable.
- The violet/indigo split is a deliberate constraint: new UI should reach for
  indigo for generic actions and reserve violet for brand + Claude, keeping the
  "Claude is involved" signal intact.

## Alternatives considered

- **Single-accent (all violet).** Simpler and trendier, but erases the
  Claude-is-special signal the product's safety UX depends on. Rejected.
- **Google Fonts via CDN.** Less setup, but breaks the offline/local-first
  packaged app and leaks a network request. Rejected in favour of `@fontsource`.
- **A CSS framework / component library (Tailwind, etc.).** Faster to style, but
  heavier, and the app is small enough that a hand-tuned token layer gives a more
  distinctive result with less churn to the existing plain-CSS components.
