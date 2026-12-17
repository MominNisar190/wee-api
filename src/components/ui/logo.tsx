import type { SVGProps } from "react";

interface LogoProps extends SVGProps<SVGSVGElement> {
  /** Icon-only mark (no wordmark) */
  iconOnly?: boolean;
  /** Override the gradient id suffix when rendering multiple instances */
  uid?: string;
  /** Size of the icon box in px (the wordmark scales proportionally) */
  size?: number;
}

/**
 * WEE API — Brand logo
 *
 * Renders the icon mark by default. Pass `iconOnly={false}` to get the
 * full horizontal lockup with the "WEE API" wordmark.
 *
 * Gradient uses the project's primary violet → cyan tokens so it
 * automatically looks correct in every colour theme.
 *
 * Usage:
 *   <Logo size={40} />
 *   <Logo size={40} iconOnly={false} />
 */
export function Logo({
  iconOnly = true,
  uid = "a",
  size = 40,
  className,
  ...props
}: LogoProps) {
  const gradId = `wee-grad-${uid}`;
  const glowId = `wee-glow-${uid}`;
  const iconW = size;
  const iconH = size;

  const icon = (
    <svg
      width={iconW}
      height={iconH}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      {...(iconOnly ? props : {})}
      className={iconOnly ? className : undefined}
    >
      <defs>
        {/* Primary gradient: violet → cyan */}
        <linearGradient id={gradId} x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%"   stopColor="#a78bfa" /> {/* violet-400 */}
          <stop offset="55%"  stopColor="#818cf8" /> {/* indigo-400 */}
          <stop offset="100%" stopColor="#38bdf8" /> {/* sky-400     */}
        </linearGradient>

        {/* Glow filter */}
        <filter id={glowId} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* Rounded square background */}
      <rect width="40" height="40" rx="10" fill={`url(#${gradId})`} />

      {/* Subtle inner shine */}
      <rect width="40" height="40" rx="10"
        fill="url(#shine)"
        opacity="0.25"
      />
      <defs>
        <linearGradient id="shine" x1="0" y1="0" x2="0" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%"   stopColor="white" stopOpacity="0.35" />
          <stop offset="100%" stopColor="white" stopOpacity="0"    />
        </linearGradient>
      </defs>

      {/*
        The mark: a stylised chat-bubble "W"
        – Outer bubble shell
        – Three dots evoke "W" / messaging
        – Tail at bottom-left like WhatsApp / iMessage
      */}
      <g filter={`url(#${glowId})`}>
        {/* Bubble body */}
        <path
          d="M8 9a3 3 0 0 1 3-3h18a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H15l-5 5v-5H11a3 3 0 0 1-3-3V9Z"
          fill="white"
          fillOpacity="0.95"
        />

        {/*
          Three gradient squares inside the bubble that form a "W" silhouette:
          left ↘ mid ↗ right
        */}
        <rect x="11" y="13" width="4" height="4" rx="1" fill={`url(#${gradId})`} />
        <rect x="18" y="13" width="4" height="4" rx="1" fill={`url(#${gradId})`} />
        <rect x="25" y="13" width="4" height="4" rx="1" fill={`url(#${gradId})`} />

        {/* Lower two squares complete the W shape */}
        <rect x="14" y="19" width="4" height="3" rx="1" fill={`url(#${gradId})`} fillOpacity="0.7" />
        <rect x="22" y="19" width="4" height="3" rx="1" fill={`url(#${gradId})`} fillOpacity="0.7" />
      </g>
    </svg>
  );

  if (iconOnly) return icon;

  /* ── Horizontal lockup ── */
  const textH = size;
  const gap = Math.round(size * 0.3);
  const fontSize = Math.round(size * 0.5);
  const subSize  = Math.round(size * 0.28);
  const totalW   = iconW + gap + Math.round(size * 3.2);

  return (
    <svg
      width={totalW}
      height={textH}
      viewBox={`0 0 ${totalW} ${textH}`}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="WEE API"
      className={className}
      {...props}
    >
      <defs>
        <linearGradient id={`${gradId}-text`} x1="0" y1="0" x2="100%" y2="0">
          <stop offset="0%"   stopColor="#a78bfa" />
          <stop offset="100%" stopColor="#38bdf8" />
        </linearGradient>
      </defs>

      {/* Icon */}
      <image href="#" width={0} height={0} /> {/* spacer trick */}
      <g>
        <rect width={iconW} height={iconH} rx={Math.round(iconW * 0.25)}
          fill={`url(#${gradId})`}
        />
        <rect width={iconW} height={iconH} rx={Math.round(iconW * 0.25)}
          fill="url(#shine-lk)"
          opacity="0.25"
        />
        <defs>
          <linearGradient id="shine-lk" x1="0" y1="0" x2="0" y2={iconH} gradientUnits="userSpaceOnUse">
            <stop offset="0%"   stopColor="white" stopOpacity="0.35" />
            <stop offset="100%" stopColor="white" stopOpacity="0"    />
          </linearGradient>
          <linearGradient id={gradId} x1="0" y1="0" x2={iconW} y2={iconH} gradientUnits="userSpaceOnUse">
            <stop offset="0%"   stopColor="#a78bfa" />
            <stop offset="55%"  stopColor="#818cf8" />
            <stop offset="100%" stopColor="#38bdf8" />
          </linearGradient>
        </defs>

        {/* Bubble path (scaled to size) */}
        <g transform={`scale(${size / 40})`}>
          <path
            d="M8 9a3 3 0 0 1 3-3h18a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H15l-5 5v-5H11a3 3 0 0 1-3-3V9Z"
            fill="white" fillOpacity="0.95"
          />
          <rect x="11" y="13" width="4" height="4" rx="1" fill={`url(#${gradId})`} />
          <rect x="18" y="13" width="4" height="4" rx="1" fill={`url(#${gradId})`} />
          <rect x="25" y="13" width="4" height="4" rx="1" fill={`url(#${gradId})`} />
          <rect x="14" y="19" width="4" height="3" rx="1" fill={`url(#${gradId})`} fillOpacity="0.7" />
          <rect x="22" y="19" width="4" height="3" rx="1" fill={`url(#${gradId})`} fillOpacity="0.7" />
        </g>
      </g>

      {/* Wordmark */}
      <text
        x={iconW + gap}
        y={Math.round(textH * 0.62)}
        fontFamily="Inter, system-ui, sans-serif"
        fontWeight="700"
        fontSize={fontSize}
        letterSpacing="-0.5"
        fill={`url(#${gradId}-text)`}
      >
        WEE
      </text>
      <text
        x={iconW + gap + Math.round(size * 1.85)}
        y={Math.round(textH * 0.62)}
        fontFamily="Inter, system-ui, sans-serif"
        fontWeight="400"
        fontSize={fontSize}
        fill="white"
        fillOpacity="0.75"
      >
        API
      </text>

      {/* Optional tagline — uncomment if needed */}
      {/* <text
        x={iconW + gap}
        y={Math.round(textH * 0.88)}
        fontFamily="Inter, system-ui, sans-serif"
        fontWeight="400"
        fontSize={subSize}
        fill="white"
        fillOpacity="0.45"
        letterSpacing="0.5"
      >
        WhatsApp Platform
      </text> */}
    </svg>
  );
}
