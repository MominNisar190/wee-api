import { ImageResponse } from "next/og";
import { NextRequest } from "next/server";

export const runtime = "edge";

/**
 * GET /api/logo
 *
 * Query params:
 *   ?size=512        — icon size in px (default 512)
 *   ?variant=icon    — "icon" (default) | "full" (horizontal lockup with wordmark)
 *   ?bg=gradient     — "gradient" (default) | "dark" | "transparent"
 *
 * Save to disk (run while dev server is running):
 *   powershell -Command "Invoke-WebRequest 'http://localhost:3000/api/logo?size=512' -OutFile 'public/logo.png'"
 *   powershell -Command "Invoke-WebRequest 'http://localhost:3000/api/logo?variant=full&size=256' -OutFile 'public/logo-full.png'"
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);

  const size    = Math.min(Math.max(parseInt(searchParams.get("size") ?? "512", 10), 16), 2048);
  const variant = searchParams.get("variant") ?? "icon";   // "icon" | "full"
  const bg      = searchParams.get("bg")      ?? "gradient"; // "gradient" | "dark" | "transparent"

  const isFullLockup  = variant === "full";
  const isDark        = bg === "dark";
  const isTransparent = bg === "transparent";

  // Brand colours
  const C_VIOLET = "#a78bfa";
  const C_INDIGO = "#818cf8";
  const C_SKY    = "#38bdf8";

  // Scale factor: the bubble SVG is drawn on a 40×40 internal grid
  const PAD = size * 0.17;
  const S   = (size - PAD * 2) / 40; // px per unit on the 40×40 grid

  const iconEl = (
    <div
      style={{
        width:  size,
        height: size,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: Math.round(size * 0.225),
        background: isTransparent
          ? "transparent"
          : `linear-gradient(135deg, ${C_VIOLET} 0%, ${C_INDIGO} 50%, ${C_SKY} 100%)`,
        position: "relative",
        overflow: "hidden",
      }}
    >
      {/* Top shine */}
      {!isTransparent && (
        <div
          style={{
            position: "absolute",
            top: 0, left: 0, right: 0,
            height: "50%",
            background: "linear-gradient(180deg,rgba(255,255,255,0.20) 0%,rgba(255,255,255,0) 100%)",
          }}
        />
      )}

      {/* Bubble + W mark — drawn on a 40×40 grid, scaled by S */}
      <svg
        width={size - PAD * 2}
        height={size - PAD * 2}
        viewBox="0 0 40 40"
        fill="none"
        style={{ position: "relative", zIndex: 1 }}
      >
        {/* White chat bubble */}
        <path
          d="M8 9a3 3 0 0 1 3-3h18a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H15l-5 5v-5H11a3 3 0 0 1-3-3Z"
          fill="white"
          fillOpacity={0.97}
        />

        {/* Top row: three squares → W top strokes */}
        <rect x="11" y="13" width="4" height="4" rx="1" fill={C_INDIGO} />
        <rect x="18" y="13" width="4" height="4" rx="1" fill={C_INDIGO} />
        <rect x="25" y="13" width="4" height="4" rx="1" fill={C_INDIGO} />

        {/* Bottom row: two squares → W bottom valleys */}
        <rect x="14" y="19" width="4" height="3" rx="1" fill={C_VIOLET} fillOpacity={0.85} />
        <rect x="22" y="19" width="4" height="3" rx="1" fill={C_VIOLET} fillOpacity={0.85} />
      </svg>
    </div>
  );

  /* ── Full horizontal lockup ─────────────────────────────────────── */
  if (isFullLockup) {
    const gap      = Math.round(size * 0.28);
    const fs       = Math.round(size * 0.48);
    const totalW   = size + gap + Math.round(size * 2.9);

    return new ImageResponse(
      (
        <div
          style={{
            width:   totalW,
            height:  size,
            display: "flex",
            alignItems: "center",
            gap: gap,
            background: isTransparent ? "transparent" : isDark ? "#0a0a14" : "#0f0f1a",
            paddingLeft:  Math.round(size * 0.08),
            paddingRight: Math.round(size * 0.08),
          }}
        >
          {iconEl}

          <div style={{ display: "flex", alignItems: "baseline", gap: Math.round(size * 0.05) }}>
            <span
              style={{
                fontFamily:  "sans-serif",
                fontWeight:  700,
                fontSize:    fs,
                color:       C_VIOLET,
                letterSpacing: "-1px",
                lineHeight:  1,
              }}
            >
              WEE
            </span>
            <span
              style={{
                fontFamily:  "sans-serif",
                fontWeight:  300,
                fontSize:    fs,
                color:       "rgba(255,255,255,0.55)",
                letterSpacing: "2px",
                lineHeight:  1,
              }}
            >
              API
            </span>
          </div>
        </div>
      ),
      { width: totalW, height: size },
    );
  }

  /* ── Icon only ──────────────────────────────────────────────────── */
  return new ImageResponse(iconEl, { width: size, height: size });
}
