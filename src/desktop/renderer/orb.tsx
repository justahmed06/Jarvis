import type { CSSProperties } from 'react';

export function Orb({ state, level, animate }: { state: string; level: number; animate: boolean }) {
  return <div className="orb" data-state={state} data-animate={animate} style={{ '--signal': level } as CSSProperties} aria-hidden="true">
    <svg viewBox="0 0 360 360" focusable="false">
      <defs>
        <radialGradient id="field">
          <stop stopColor="#1a70b0" stopOpacity=".58"/>
          <stop offset=".52" stopColor="#213b88" stopOpacity=".3"/>
          <stop offset="1" stopColor="#101240" stopOpacity="0"/>
        </radialGradient>
        <radialGradient id="sphere" cx=".37" cy=".32" r=".73">
          <stop stopColor="#b4fff5"/>
          <stop offset=".16" stopColor="#38e1e5"/>
          <stop offset=".39" stopColor="#147bb1"/>
          <stop offset=".65" stopColor="#234c9b"/>
          <stop offset=".91" stopColor="#161943"/>
          <stop offset="1" stopColor="#5769c1"/>
        </radialGradient>
        <radialGradient id="plume">
          <stop stopColor="#d2fffb" stopOpacity=".95"/>
          <stop offset=".29" stopColor="#6cf3ea" stopOpacity=".75"/>
          <stop offset=".61" stopColor="#2ec6ed" stopOpacity=".30"/>
          <stop offset="1" stopColor="#339aee" stopOpacity="0"/>
        </radialGradient>
        <radialGradient id="violet">
          <stop stopColor="#c8a3ff" stopOpacity=".9"/>
          <stop offset=".4" stopColor="#8365ed" stopOpacity=".65"/>
          <stop offset="1" stopColor="#5951d4" stopOpacity="0"/>
        </radialGradient>
        <linearGradient id="rim" x2=".84" y2="1">
          <stop stopColor="#8bf9ed"/><stop offset=".45" stopColor="#40b9f2" stopOpacity=".2"/>
          <stop offset="1" stopColor="#8c89ff" stopOpacity=".8"/>
        </linearGradient>
        <clipPath id="core-boundary"><circle cx="180" cy="180" r="101"/></clipPath>
      </defs>
      <circle cx="180" cy="180" r="176" fill="url(#field)"/>
      <g fill="none" strokeWidth=".7">
        <circle cx="180" cy="180" r="131" stroke="#5da6c3" opacity=".24"/>
        <circle cx="180" cy="180" r="149" stroke="#5da6c3" opacity=".14" strokeDasharray="2 7"/>
        <path d="M 72,81 A 146,146 0 0 1 238,46 M 291,275 A 146,146 0 0 1 151,323" stroke="url(#rim)" opacity=".58"/>
        <path d="M 54,180 h21 M 285,180 h21 M 180,53 v17 M 180,290 v17" stroke="#92d8dd" opacity=".38"/>
      </g>
      <g className="orb-core">
        <circle cx="180" cy="180" r="101" fill="url(#sphere)"/>
        <g clipPath="url(#core-boundary)">
          <g className="orb-flow">
            <ellipse cx="215" cy="216" rx="98" ry="70" fill="url(#violet)" transform="rotate(35 215 216)"/>
            <ellipse cx="139" cy="154" rx="108" ry="62" fill="url(#plume)" transform="rotate(29 139 154)"/>
            <ellipse cx="175" cy="191" rx="117" ry="24" fill="url(#plume)" transform="rotate(-23 175 191)"/>
            <path d="M45 203c61-55 113-66 165-25s74 49 106 24M51 213c63-51 118-56 162-21s74 44 108 20M71 239c50-47 92-51 152-15s67 29 92 8" stroke="#b5f7ff" opacity=".25" fill="none"/>
          </g>
          <path d="M61 199c25 4 53 18 87 32s79 19 143-23v110H61Z" fill="#111636" opacity=".24"/>
        </g>
        <circle cx="180" cy="180" r="101" stroke="url(#rim)" strokeWidth="1.4" fill="none"/>
      </g>
      <ellipse className="orb-orbit" cx="180" cy="180" rx="143" ry="53" transform="rotate(-27 180 180)" stroke="url(#rim)" strokeWidth=".9" fill="none" opacity=".62"/>
      <circle cx="287" cy="117" r="2" fill="#86f5f0"/>
      <circle cx="100" cy="283" r="1.5" fill="#8f9aff" opacity=".8"/>
    </svg>
  </div>;
}
