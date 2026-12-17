export type Palette = Record<
  'surface' | 'ink' | 'ink2' | 'muted' | 'grid' | 'axis' | 'ramp-low' | 'accent' | 'c1' | 'c2' | 'c3' | 'c4' | 'add' | 'del' | 'h0' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5',
  string
>;

/**
 * Every palette is checked for color-vision safety against its own surface:
 * categorical slots keep a fixed order, and magnitude uses one hue whose quietest step
 * still shows on the surface. `accent` is that hue, for a chart of one series. Text
 * clears 4.5:1. Inside an <img> an SVG follows the OS color scheme and has no hover,
 * so every value is also in the text cards, which act as the table view.
 */
export const THEMES = {
  /**
   * GitHub's own backgrounds and grays, so on a GitHub page the image reads as one of its
   * bordered boxes, and its greens: usage is drawn the way its contribution graph draws a
   * year. The quietest green is darker than GitHub's, which nearly vanishes on white.
   * Added and removed are its green and red, which red-green color blindness can't tell
   * apart, so that chart also says which is which by side and by sign.
   */
  github: {
    light: {
      surface: '#ffffff', ink: '#1f2328', ink2: '#424a53', muted: '#656d76', grid: '#d0d7de', axis: '#afb8c1', 'ramp-low': '#afb8c1', accent: '#2da44e',
      c1: '#2a78d6', c2: '#eb6834', c3: '#1baf7a', c4: '#eda100', add: '#1a7f37', del: '#cf222e',
      h0: '#eaeef2', h1: '#4ac26b', h2: '#2da44e', h3: '#1a7f37', h4: '#116329', h5: '#044f1e',
    },
    dark: {
      surface: '#0d1117', ink: '#e6edf3', ink2: '#c9d1d9', muted: '#8b949e', grid: '#30363d', axis: '#3d444d', 'ramp-low': '#4d5560', accent: '#3fb950',
      c1: '#3987e5', c2: '#d95926', c3: '#199e70', c4: '#c98500', add: '#3fb950', del: '#f85149',
      h0: '#21262d', h1: '#0f5323', h2: '#196c2e', h3: '#2ea043', h4: '#3fb950', h5: '#56d364',
    },
  },
  /**
   * Tokyo Night in dark mode and its Day variant in light mode. Its blue, orange, cyan and
   * yellow are kept, at the lightness a chart needs; its green is left out, because next
   * to yellow and orange it can't be told apart with red-green color blindness. Magnitude
   * is its blue, and added and removed a blue and a red of equal lightness.
   */
  'tokyo-night': {
    light: {
      surface: '#e1e2e7', ink: '#3760bf', ink2: '#475692', muted: '#596089', grid: '#c4c8da', axis: '#a8aecb', 'ramp-low': '#a1a6c5', accent: '#2e7de9',
      c1: '#2e7de9', c2: '#b15c00', c3: '#007197', c4: '#a0731c', add: '#2e7de9', del: '#e8155b',
      h0: '#c4c8da', h1: '#5a9efe', h2: '#3483f0', h3: '#176ad4', h4: '#0053b2', h5: '#013e89',
    },
    dark: {
      surface: '#1a1b26', ink: '#c0caf5', ink2: '#a9b1d6', muted: '#7f86ad', grid: '#292e42', axis: '#3b4261', 'ramp-low': '#4a5175', accent: '#698fe3',
      c1: '#698fe3', c2: '#d3763b', c3: '#0aa4bc', c4: '#b88841', add: '#698fe3', del: '#e1627b',
      h0: '#292e42', h1: '#2a4b98', h2: '#4468b8', h3: '#6086d9', h4: '#7da6fb', h5: '#acc7ff',
    },
  },
  dracula: {
    light: {
      surface: '#fffbf6', ink: '#282a36', ink2: '#454158', muted: '#675c78', grid: '#dad3e5', axis: '#aea4bd', 'ramp-low': '#aaa3b6', accent: '#8047ba',
      c1: '#734dba', c2: '#c36016', c3: '#007c80', c4: '#b63374', add: '#008257', del: '#ba274b',
      h0: '#ece4f0', h1: '#b796d5', h2: '#a073c9', h3: '#8752bb', h4: '#683695', h5: '#401963',
    },
    dark: {
      surface: '#282a36', ink: '#f8f8f2', ink2: '#ddd6fa', muted: '#acb4d8', grid: '#44475a', axis: '#6272a4', 'ramp-low': '#656b82', accent: '#bd93f9',
      c1: '#bd93f9', c2: '#ffb86c', c3: '#8be9fd', c4: '#ff79c6', add: '#50fa7b', del: '#ff5555',
      h0: '#44475a', h1: '#65518b', h2: '#8362b0', h3: '#9c7adc', h4: '#bd93f9', h5: '#e6ceff',
    },
  },
  catppuccin: {
    light: {
      surface: '#eff1f5', ink: '#313244', ink2: '#4c4f69', muted: '#5c5f77', grid: '#ccd0da', axis: '#9ca0b0', 'ramp-low': '#9ca0b0', accent: '#8839ef',
      c1: '#1e66f5', c2: '#cf5902', c3: '#147e77', c4: '#b92c83', add: '#327d23', del: '#d20f39',
      h0: '#dce0e8', h1: '#d285bc', h2: '#bb64a9', h3: '#9c448e', h4: '#782e6e', h5: '#4b1d4b',
    },
    dark: {
      surface: '#1e1e2e', ink: '#cdd6f4', ink2: '#bac2de', muted: '#a6adc8', grid: '#313244', axis: '#585b70', 'ramp-low': '#585b70', accent: '#cba6f7',
      c1: '#89b4fa', c2: '#fab387', c3: '#94e2d5', c4: '#f5c2e7', add: '#a6e3a1', del: '#f38ba8',
      h0: '#313244', h1: '#784567', h2: '#995786', h3: '#be77ac', h4: '#dca0cd', h5: '#f5c2e7',
    },
  },
  nord: {
    light: {
      surface: '#eceff4', ink: '#2e3440', ink2: '#3b4252', muted: '#4c566a', grid: '#d0d9e6', axis: '#9cafbf', 'ramp-low': '#98a5b4', accent: '#366d82',
      c1: '#426da1', c2: '#ac552f', c3: '#10766a', c4: '#91547c', add: '#457532', del: '#ac3946',
      h0: '#d8dee9', h1: '#72a8bd', h2: '#598aab', h3: '#396f91', h4: '#2a536d', h5: '#203746',
    },
    dark: {
      surface: '#2e3440', ink: '#eceff4', ink2: '#e5e9f0', muted: '#b7c6db', grid: '#434c5e', axis: '#636f85', 'ramp-low': '#687384', accent: '#88c0d0',
      c1: '#81a1c1', c2: '#d08770', c3: '#8fbcbb', c4: '#ebcb8b', add: '#a3be8c', del: '#e5818a',
      h0: '#3b4252', h1: '#4b6b88', h2: '#597fa0', h3: '#70a1bc', h4: '#88c0d0', h5: '#b7edee',
    },
  },
} satisfies Record<string, { light: Palette; dark: Palette }>;

export type Theme = keyof typeof THEMES;
export const DEFAULT_THEME: Theme = 'github';
export const THEME_LABELS: Record<Theme, string> = {
  github: 'GitHub', 'tokyo-night': 'Tokyo Night', dracula: 'Dracula', catppuccin: 'Catppuccin', nord: 'Nord',
};
export const THEME_NAMES = Object.keys(THEMES) as Theme[];

/** Reads a theme name loosely, so "tokyonight" and "Tokyo-Night" work too. Anything else is the default. */
export function themeNamed(value: string | null): Theme {
  const wanted = (value ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return THEME_NAMES.find((name) => name.replace(/-/g, '') === wanted) ?? DEFAULT_THEME;
}
