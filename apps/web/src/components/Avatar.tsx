// Deterministic color avatar from a name/id. The hue is stashed in a CSS
// custom property so the actual lightness adapts per theme (see .avatar in
// styles.css). Claude gets the brand mark so "Claude" is unmistakable. Pure
// presentation — no room data beyond the display name.

import type { CSSProperties } from "react";
import { BrandMark } from "./Brand.js";

function hashHue(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return h % 360;
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "?") + (words[1]?.[0] ?? "")).toUpperCase();
}

export function Avatar({
  name,
  seed,
  size = 28,
  variant,
}: {
  name: string;
  seed?: string;
  size?: number;
  variant?: "claude" | "system";
}) {
  const box: CSSProperties = { width: size, height: size };

  if (variant === "claude") {
    return (
      <span className="avatar avatar-claude" style={box} aria-hidden="true">
        <BrandMark size={size} />
      </span>
    );
  }
  if (variant === "system") {
    return (
      <span className="avatar avatar-system" style={box} aria-hidden="true">
        ⋯
      </span>
    );
  }

  const style = {
    ...box,
    fontSize: `${Math.round(size * 0.4)}px`,
    ["--h" as string]: String(hashHue(seed ?? name)),
  } as CSSProperties;
  return (
    <span className="avatar" style={style} aria-hidden="true">
      {initials(name)}
    </span>
  );
}
