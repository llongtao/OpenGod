import React from 'react'

// Layered ink washes. The small boat sits on the clear strip between banks.
export function Landscape() {
  return (
    <svg className="landscape" viewBox="0 0 760 242" aria-hidden="true">
      <defs>
        <linearGradient id="mist" x2="0" y2="1">
          <stop stopColor="#253f3c" />
          <stop offset="1" stopColor="#899489" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="edge">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".23" stopColor="white" />
          <stop offset=".77" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <mask id="paperEdge">
          <rect width="760" height="242" fill="url(#edge)" />
        </mask>
        <filter id="inkWash" x="-5%" y="-10%" width="110%" height="120%">
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".085 .15"
            numOctaves="4"
            seed="4"
            result="noise"
          />
          <feDisplacementMap
            in="SourceGraphic"
            in2="noise"
            scale="13"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </defs>
      <circle cx="444" cy="79" r="28" fill="#c25c40" opacity=".88" />
      <g mask="url(#paperEdge)" fill="url(#mist)">
        <g filter="url(#inkWash)">
          <path
            opacity=".23"
            d="M0 124 96 84 133 101 171 93 206 105 260 74 282 79 310 57 332 84 342 78 382 105 410 99 437 113 495 90 510 98 586 43 668 117 760 110V151H0Z"
          />
          <path
            opacity=".46"
            d="M0 94 84 61 116 74 151 45 161 61 180 55 205 89 220 81 255 103 272 100 318 131 381 147H0Z"
          />
          <path
            opacity=".48"
            d="M381 154 452 131 476 132 527 104 543 107 578 75 591 84 622 55 651 26 682 50 700 48 760 89V164Z"
          />
          <path
            opacity=".8"
            d="M0 83 71 112 103 88 122 94 145 120 160 114 187 129 224 132 254 149 315 164H0Z"
          />
          <path
            opacity=".77"
            d="M472 168 527 150 566 144 593 122 617 125 663 87 676 90 716 44 760 65V181Z"
          />
          <path fill="#334b44" opacity=".81" d="M555 173 601 162 629 149 645 156 689 132 760 116V174Z" />
        </g>
        <path
          stroke="#41574e"
          strokeWidth=".8"
          opacity=".5"
          d="M70 168h210m-36 4h85m151 5h262m-565 10h103m117-9h50m91 12h99m-427 18h129m121-5h79m-136 15h97"
        />
        <path fill="#283833" d="M337 191q39 5 82-1l-11 7h-61zM361 192q4-18 16-13l12 1 6 12z" />
        <path stroke="#263730" strokeWidth="2" d="M402 190l-1-12-6 6m4-3 26 22" />
        <circle cx="401" cy="176" r="2.4" fill="#263730" />
        <path stroke="#2b4038" d="M332 198h87m-67 4h45m-31 4h44" opacity=".55" />
        <path
          fill="none"
          stroke="#3d4f46"
          strokeWidth="1.4"
          d="M353 48q6 0 9 5 1-6 7-8m6-10q5 1 7 4 1-4 6-5m-46 26 5 2 5-4"
        />
      </g>
    </svg>
  )
}
