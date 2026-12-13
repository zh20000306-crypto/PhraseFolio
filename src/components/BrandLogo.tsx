import React from 'react';

interface BrandLogoProps {
  className?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({ className = 'w-9 h-9' }) => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id="parlance-ink" x1="8" y1="6" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#292524" />
          <stop offset="100%" stopColor="#171412" />
        </linearGradient>
        <linearGradient id="parlance-dot" x1="36" y1="31" x2="45" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F97316" />
          <stop offset="100%" stopColor="#EA580C" />
        </linearGradient>
      </defs>

      {/* Deep charcoal editorial seal */}
      <rect width="64" height="64" rx="16" fill="url(#parlance-ink)" />
      <rect
        x="1"
        y="1"
        width="62"
        height="62"
        rx="15"
        stroke="#FFFFFF"
        strokeOpacity="0.1"
        strokeWidth="1.5"
      />

      {/* Crisp warm-ivory editorial speech emblem */}
      <path
        d="M21 16H43C46.866 16 50 19.134 50 23V36C50 39.866 46.866 43 43 43H26.4L18.2 48.6C17.15 49.32 15.72 48.57 15.72 47.3V42.3C14.64 40.92 14 39.18 14 37.3V23C14 19.134 17.134 16 21 16Z"
        fill="#FFFDF9"
      />

      {/* Editorial phrase strokes + signature terracotta punctuation accent */}
      <rect x="21.5" y="24.5" width="21" height="3.6" rx="1.8" fill="#1C1917" />
      <rect x="21.5" y="31.8" width="12.5" height="3.6" rx="1.8" fill="#78716C" />
      <circle cx="39.8" cy="33.6" r="3.4" fill="url(#parlance-dot)" />
    </svg>
  );
};
