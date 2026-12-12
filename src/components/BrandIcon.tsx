import React from "react";
import Image from "next/image";

export interface BrandIconProps {
  className?: string;
  size?: number;
  width?: number;
  height?: number;
  priority?: boolean;
  variant?: "legacy" | "new" | "full";
}

/**
 * Career Monke Brand Logo & Mascot Icon
 * - "full": Final brand wordmark (4000x854, wide blue logo with monkey-face o).
 * - "new" / "legacy": Monkey-face square icon (the o of the new wordmark) for round buttons, avatars, and app rails.
 */
export default function BrandIcon({
  className = "w-6 h-6",
  size,
  width,
  height,
  priority = false,
  variant = "legacy",
}: BrandIconProps) {
  if (variant === "full") {
    // The final wordmark is wide (2000x427 source, ratio ~4.68), so width derives from
    // the requested height: every call site keeps its height and the wordmark is not squashed.
    const h = height || 80;
    const w = Math.round(h * (2000 / 427));
    return (
      <Image
        src="/careermonke-logo-final.webp"
        alt="Career Monke"
        width={w}
        height={h}
        className={`select-none object-contain ${className}`}
        draggable={false}
        priority={priority}
      />
    );
  }

  const w = width || size || (variant === "new" ? 48 : 36);
  const h = height || size || (variant === "new" ? 48 : 36);

  return (
    <Image
      src="/icon.png"
      alt="Career Monke"
      width={w}
      height={h}
      className={`select-none object-contain ${className}`}
      draggable={false}
      priority={priority}
    />
  );
}
