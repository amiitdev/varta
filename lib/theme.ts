export const colors = {
  // AMOLED dark palette: pure black background, neutral charcoal surfaces,
  // emerald accent (no blue cast) and warm-gold links for strong contrast.
  primary: '#0E8A5F',
  primaryText: '#6EE7B7',
  primarySoft: '#0B1F18',
  background: '#000000',
  surface: '#0B0B0C',
  surfaceRaised: '#151517',
  border: '#26262A',
  text: '#F4F4F5',
  textMuted: '#A1A1AA',
  textOnPrimary: '#FFFFFF',
  ownBubble: '#0A5C48',
  peerBubble: '#161618',
  link: '#FDE68A',
  danger: '#F87171',
  dangerSoft: '#2A1517',
  success: '#4ADE80',
  successSoft: '#0E2419',
  warning: '#FBBF24',
  warningSoft: '#2A2110',
  overlay: 'rgba(0, 0, 0, 0.97)',
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 18,
  pill: 999,
} as const;
