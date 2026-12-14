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
        <linearGradient
          id="phrasefolio-bg"
          x1="8"
          y1="4"
          x2="56"
          y2="60"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#2C2623" />
          <stop offset="100%" stopColor="#161311" />
        </linearGradient>
        <linearGradient
          id="phrasefolio-page"
          x1="15"
          y1="13"
          x2="48"
          y2="51"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FFFDF9" />
          <stop offset="100%" stopColor="#F5ECE0" />
        </linearGradient>
        <linearGradient
          id="phrasefolio-ribbon"
          x1="36"
          y1="10"
          x2="44"
          y2="27"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#EA580C" />
        </linearGradient>
      </defs>

      {/* Deep warm-espresso squircle seal */}
      <rect width="64" height="64" rx="16" fill="url(#phrasefolio-bg)" />
      <rect
        x="1"
        y="1"
        width="62"
        height="62"
        rx="15"
        stroke="#FFFDF9"
        strokeOpacity="0.12"
        strokeWidth="1.5"
      />

      {/* Subtle stacked back card evoking accumulated expressions */}
      <rect
        x="21"
        y="18"
        width="30"
        height="35"
        rx="6"
        fill="#E7D8C3"
        fillOpacity="0.2"
      />

      {/* Main warm-ivory notebook sheet */}
      <rect
        x="14.5"
        y="13"
        width="33.5"
        height="38"
        rx="6"
        fill="url(#phrasefolio-page)"
      />

      {/* Bound notebook left spine */}
      <path
        d="M20.5 13H20.5C17.1863 13 14.5 15.6863 14.5 19V45C14.5 48.3137 17.1863 51 20.5 51H20.5V13Z"
        fill="#E8DAC6"
      />
      <line
        x1="20.5"
        y1="13"
        x2="20.5"
        y2="51"
        stroke="#D8C6AC"
        strokeWidth="1.2"
      />

      {/* Signature amber bookmark ribbon */}
      <path
        d="M35.5 10.5H43.5V26.2C43.5 26.85 42.74 27.2 42.24 26.78L39.5 24.45L36.76 26.78C36.26 27.2 35.5 26.85 35.5 26.2V10.5Z"
        fill="url(#phrasefolio-ribbon)"
      />

      {/* Highlighted target idiom bar + editorial note strokes */}
      <rect x="24" y="21.5" width="8.5" height="3.8" rx="1.9" fill="#D97706" />
      <rect x="24" y="30.2" width="19" height="3.8" rx="1.9" fill="#1C1917" />
      <rect x="24" y="38.4" width="13.5" height="3.6" rx="1.8" fill="#8C8277" />
    </svg>
  );
};
