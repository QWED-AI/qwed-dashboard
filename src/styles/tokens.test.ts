import { describe, expect, it } from 'vitest';
import css from './tokens.css?raw';

/** The custom properties of the block that starts with `head`. */
function block(head: string): Record<string, string> {
  const start = css.indexOf(`${head} {`);
  const body = css.slice(start, css.indexOf('}', start)).replaceAll(/\/\*[\s\S]*?\*\//g, '');
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
}

const light = block('\n:root');
const dark = block("\n:root[data-theme='dark']");
const darkBySystem = block(":root:not([data-theme='light'])");

const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a = '', b = ''): number {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

it('gives the dark theme the same colours, chosen or from the system', () => {
  expect(Object.keys(dark).length).toBeGreaterThan(20);
  expect(darkBySystem).toEqual(dark);
});

describe.each([
  ['light', light],
  ['dark', { ...light, ...dark }],
])('the %s theme', (_name, t) => {
  it.each([
    ['ink', 'canvas'], ['text', 'canvas'], ['muted', 'canvas'], ['ink', 'bad-soft'],
    ['accent-text', 'canvas'], ['ok', 'canvas'], ['ok', 'ok-soft'], ['un', 'sunk'],
    ['bad', 'canvas'], ['bad', 'bad-soft'], ['on-bad', 'bad'], ['btn-text', 'btn'],
  ])('reads %s on %s', (words, ground) => {
    expect(contrast(t[words], t[ground])).toBeGreaterThanOrEqual(4.5);
  });

  it('reads white on the ADMIT chip', () => {
    expect(contrast('#ffffff', t.go)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['accent', 'go', 'v-ok', 'v-un', 'v-bad', 'v-none'])('shows %s against the card', (mark) => {
    expect(contrast(t[mark], t.raise)).toBeGreaterThanOrEqual(3);
  });

  it('parts the chart’s two solid fills by lightness, which colour blindness leaves alone', () => {
    expect(contrast(t['v-un'], t['v-bad'])).toBeGreaterThanOrEqual(3);
  });

  it('has no green, amber or red', () => {
    for (const [name, value] of Object.entries(t)) {
      if (!/^#[0-9a-f]{6}$/.test(value)) continue;
      const [r = 0, g = 0, b = 0] = channels(value);
      // Either near grey, or blue above the other two.
      const grey = Math.max(r, g, b) - Math.min(r, g, b) <= 12;
      expect(grey || (b > r && b > g), `--${name}: ${value}`).toBe(true);
    }
  });
});
