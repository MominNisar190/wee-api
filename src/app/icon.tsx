import { ImageResponse } from "next/og";

// Brand favicon — rendered by Next.js at build time and injected as
// <link rel="icon"> in <head>. Uses the same mark as <Logo /> in
// src/components/ui/logo.tsx: gradient square + stylised W bubble.

export const runtime = "edge";
export const size = { width: 32, height: 32 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: 32,
          height: 32,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          // Violet → sky gradient matching the Logo component
          background: "linear-gradient(135deg, #a78bfa 0%, #818cf8 55%, #38bdf8 100%)",
          borderRadius: 8,
        }}
      >
        {/* Bubble shell */}
        <svg
          width="22"
          height="22"
          viewBox="0 0 40 40"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* White bubble */}
          <path
            d="M8 9a3 3 0 0 1 3-3h18a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H15l-5 5v-5H11a3 3 0 0 1-3-3V9Z"
            fill="white"
          />
          {/* Three gradient dots forming the W mark */}
          <rect x="11" y="13" width="4" height="4" rx="1" fill="#818cf8" />
          <rect x="18" y="13" width="4" height="4" rx="1" fill="#818cf8" />
          <rect x="25" y="13" width="4" height="4" rx="1" fill="#818cf8" />
          <rect x="14" y="19" width="4" height="3" rx="1" fill="#a78bfa" fillOpacity="0.8" />
          <rect x="22" y="19" width="4" height="3" rx="1" fill="#a78bfa" fillOpacity="0.8" />
        </svg>
      </div>
    ),
    { ...size },
  );
}
