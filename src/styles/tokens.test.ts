import { describe, expect, it } from 'vitest';
import app from './app.css?raw';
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
    ['bad', 'canvas'], ['bad', 'bad-soft'], ['on-bad', 'bad'], ['on-go', 'go'], ['btn-text', 'btn'],
  ])('reads %s on %s', (words, ground) => {
    expect(contrast(t[words], t[ground])).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['accent', 'go', 'v-ok', 'v-un', 'v-bad', 'v-none'])('shows %s against the card', (mark) => {
    expect(contrast(t[mark], t.raise)).toBeGreaterThanOrEqual(3);
  });

  it('parts the chart’s two solid fills by lightness, which colour blindness leaves alone', () => {
    expect(contrast(t['v-un'], t['v-bad'])).toBeGreaterThanOrEqual(3);
  });
});

describe('the colours written in the styles', () => {
  /** Every colour literal, as its channels, or null for an rgb() not in whole numbers: in a gradient or a shadow too. */
  function literals(source: string): { text: string; rgb: number[] | null }[] {
    const code = source.replaceAll(/\/\*[\s\S]*?\*\//g, '');
    const hex = [...code.matchAll(/#[0-9a-f]{3,8}\b/gi)].map(([text]) => {
      const short = text.length < 7;
      const full = short ? `#${[...text.slice(1, 4)].map((d) => d + d).join('')}` : text;
      return { text, rgb: channels(full) };
    });
    const rgb = [...code.matchAll(/rgba?\([^)]*\)/gi)].map(([text]) => {
      const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)\s*(?:[,/][^)]*)?\)$/i.exec(text);
      return { text, rgb: m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null };
    });
    return [...hex, ...rgb];
  }

  /** Near grey, or blue above the other two. A colour that cannot be read is refused. */
  function allowed(rgb: number[] | null): boolean {
    if (!rgb) return false;
    const [r = 0, g = 0, b = 0] = rgb;
    return Math.max(r, g, b) - Math.min(r, g, b) <= 12 || (b > r && b > g);
  }

  it('finds a green or a red wherever it stands', () => {
    const found = literals('a { background: linear-gradient(#f00 0, #2a44e8 1px); color: rgb(19 107 79 / 0.5); }');
    expect(found.filter((c) => !allowed(c.rgb)).map((c) => c.text)).toEqual(['#f00', 'rgb(19 107 79 / 0.5)']);
  });

  it.each([
    'rgb(100% 0% 0%)', 'rgb( 255 0 0)', 'rgb(255.0 0 0)', 'RGB(255, 0, 0)', 'rgba(255,0,0,.5)', 'rgb(\n255 0 0)',
    'rgb(+255 0 0)', 'rgb(2.55e2 0 0)', 'rgb(none 0 0)', 'rgb(var(--x) / 1)', 'rgb(from #fff r 0 0)', '#F00F', '#ff0000ff',
  ])('refuses %j', (colour) => {
    expect(literals(`a { color: ${colour}; }`).some((c) => !allowed(c.rgb))).toBe(true);
  });

  it.each(['rgb( 42 68 232 )', 'rgba(20, 20, 20, 0.04)', 'rgb(42 68 232 / 50%)', '#fff'])('takes %j', (colour) => {
    const found = literals(`a { color: ${colour}; }`);
    expect(found).toHaveLength(1);
    expect(found.every((c) => allowed(c.rgb))).toBe(true);
  });

  it.each([
    ['tokens.css', css],
    ['app.css', app],
  ])('has no green, amber or red in %s', (_name, source) => {
    expect(literals(source).length).toBeGreaterThan(0);
    expect(literals(source).filter((c) => !allowed(c.rgb)).map((c) => c.text)).toEqual([]);
    // Written another way, a colour would pass unread.
    const code = source.replaceAll(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(/\b(?:hsla?|hwb|lab|lch|oklab|oklch|color)\(|:[^;{}]*\b(?:red|green|lime|orange|amber|gold|yellow|crimson|tomato)\b/i);
  });
});
