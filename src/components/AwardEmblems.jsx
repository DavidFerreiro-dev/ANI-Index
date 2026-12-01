import React, { useState } from "react";

export function detectMajorAwardType(label = "", awardQid = "") {
  const lower = label.toLowerCase();
  if (["Q103916", "Q103618", "Q106291", "Q106301"].includes(awardQid) ||
    lower.includes("academy award") || lower.includes("oscar") || lower.includes("premio oscar")) {
    return "oscar";
  }
  if (lower.includes("cannes") || lower.includes("prix d'interprétation")) return "cannes";
  if (lower.includes("bafta")) return "bafta";
  if (lower.includes("golden globe") || lower.includes("globo de oro")) return "globe";
  if (lower.includes("screen actors guild") || lower.includes("sag award")) return "sag";
  if (lower.includes("independent spirit")) return "spirit";
  if (lower.includes("critics' choice") || lower.includes("critics choice")) return "critics";
  if (lower.includes("emmy")) return "emmy";
  return null;
}

const OFFICIAL_AWARD_LOGOS = {
  oscar: "https://commons.wikimedia.org/wiki/Special:FilePath/Academy_Award_trophy.svg",
  bafta: "https://commons.wikimedia.org/wiki/Special:FilePath/BAFTA_logo.svg",
  globe: "https://commons.wikimedia.org/wiki/Special:FilePath/Golden_Globe_Award_logo.svg",
  sag: "https://commons.wikimedia.org/wiki/Special:FilePath/Screen_Actors_Guild_Award_logo.svg",
  cannes: "https://commons.wikimedia.org/wiki/Special:FilePath/Festival_de_Cannes_logo.svg",
  spirit: "https://commons.wikimedia.org/wiki/Special:FilePath/Film_Independent_Spirit_Awards_logo.svg",
  emmy: "https://commons.wikimedia.org/wiki/Special:FilePath/Emmy_Award_statuette.svg"
};

function FallbackSvgEmblem({ type, size = 28, className = "" }) {
  if (type === "oscar") {
    return (
      <svg width={size} height={size} viewBox="0 0 36 36" className={className} aria-label="Academy Award (Oscar)">
        <circle cx="18" cy="18" r="17" fill="#1e1b10" stroke="#f59e0b" strokeWidth="1.5" />
        <circle cx="18" cy="10" r="3" fill="#fbbf24" />
        <path d="M14.5 14h7l-1.2 10h-4.6L14.5 14z" fill="#fbbf24" />
        <rect x="13" y="25" width="10" height="3.5" rx="1" fill="#d97706" />
      </svg>
    );
  }
  if (type === "cannes") {
    return (
      <svg width={size} height={size} viewBox="0 0 36 36" className={className} aria-label="Festival de Cannes">
        <circle cx="18" cy="18" r="17" fill="#0f172a" stroke="#38bdf8" strokeWidth="1.5" />
        <path d="M18 28c0-7 0-14 0-19M18 22c-4-1-6-4-7-7M18 22c4-1 6-4 7-7M18 17c-3.5-1-5-3.5-5.5-6M18 17c3.5-1 5-3.5 5.5-6" stroke="#fbbf24" strokeWidth="1.8" strokeLinecap="round" fill="none" />
      </svg>
    );
  }
  if (type === "bafta") {
    return (
      <svg width={size} height={size} viewBox="0 0 36 36" className={className} aria-label="BAFTA">
        <circle cx="18" cy="18" r="17" fill="#18181b" stroke="#eab308" strokeWidth="1.5" />
        <path d="M12 10c0 8 2 14 6 14s6-6 6-14c-2 1.5-4 2-6 2s-4-.5-6-2z" fill="#facc15" />
        <circle cx="15.5" cy="15.5" r="1.2" fill="#18181b" />
        <circle cx="20.5" cy="15.5" r="1.2" fill="#18181b" />
      </svg>
    );
  }
  if (type === "globe") {
    return (
      <svg width={size} height={size} viewBox="0 0 36 36" className={className} aria-label="Golden Globe">
        <circle cx="18" cy="18" r="17" fill="#1c1917" stroke="#f59e0b" strokeWidth="1.5" />
        <circle cx="18" cy="14" r="6" fill="#fbbf24" />
        <ellipse cx="18" cy="14" rx="6" ry="2.2" fill="none" stroke="#78350f" strokeWidth="1" />
        <path d="M14 23h8l-1.5 5h-5L14 23z" fill="#d97706" />
      </svg>
    );
  }
  if (type === "sag") {
    return (
      <svg width={size} height={size} viewBox="0 0 36 36" className={className} aria-label="SAG Award">
        <circle cx="18" cy="18" r="17" fill="#111827" stroke="#94a3b8" strokeWidth="1.5" />
        <path d="M13 11l5 2 5-2v9c0 3.5-2.2 6-5 7-2.8-1-5-3.5-5-7v-9z" fill="#cbd5e1" />
        <circle cx="16" cy="16" r="1" fill="#111827" />
        <circle cx="20" cy="16" r="1" fill="#111827" />
      </svg>
    );
  }
  if (type === "spirit" || type === "critics" || type === "emmy") {
    return (
      <svg width={size} height={size} viewBox="0 0 36 36" className={className} aria-label={type}>
        <circle cx="18" cy="18" r="17" fill="#0f172a" stroke="#38bdf8" strokeWidth="1.5" />
        <polygon points="18,7 21,14 28,15 23,20 24,27 18,24 12,27 13,20 8,15 15,14" fill="#38bdf8" />
      </svg>
    );
  }
  return null;
}

export function AwardEmblem({ type, size = 28, className = "" }) {
  const [imgFailed, setImgFailed] = useState(false);
  if (!type) return null;

  const url = OFFICIAL_AWARD_LOGOS[type];
  if (url && !imgFailed) {
    return (
      <span
        className={`inline-flex items-center justify-center rounded-full bg-white/95 p-1 border border-amber-500/40 shadow-sm overflow-hidden ${className}`}
        style={{ width: size, height: size }}
      >
        <img
          src={url}
          alt={type}
          className="h-full w-full object-contain"
          loading="lazy"
          onError={() => setImgFailed(true)}
        />
      </span>
    );
  }

  return <FallbackSvgEmblem type={type} size={size} className={className} />;
}
