export const APP_CONSTANTS = {
  TOAST_DURATION_MS: 3600,
  /** Zoom at which the shared map markers stop clustering, and the cluster size in pixels. */
  CLUSTER_MAX_ZOOM: 14,
  CLUSTER_RADIUS: 45,
  MAP_MAX_ZOOM: 18,
  MAP_FADE_DURATION: 150,
  AVATAR_COLORS: [
    '#6366f1',
    '#8b5cf6',
    '#ec4899',
    '#f97316',
    '#22c55e',
    '#06b6d4',
    '#f59e0b',
    '#3b82f6',
  ] as readonly string[],
  COVER_GRADIENTS: [
    'linear-gradient(135deg,#667eea,#764ba2)',
    'linear-gradient(135deg,#f093fb,#f5576c)',
    'linear-gradient(135deg,#4facfe,#00f2fe)',
    'linear-gradient(135deg,#43e97b,#38f9d7)',
    'linear-gradient(135deg,#fa709a,#fee140)',
    'linear-gradient(135deg,#a18cd1,#fbc2eb)',
    'linear-gradient(135deg,#fd7543,#f7ba2a)',
    'linear-gradient(135deg,#30cfd0,#667eea)',
  ] as readonly string[],
} as const;
