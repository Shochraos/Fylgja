// An sRGB colour as `#rrggbb` in lower case, the form the API stores, and as hue, saturation and brightness (HSV), the
// three values the colour picker works in.

export interface Hsv {
  /** Degrees, from 0 up to but not including 360. */
  readonly hue: number;
  /** 0 to 1. */
  readonly saturation: number;
  /** 0 to 1. */
  readonly brightness: number;
}

/** `#rrggbb` in lower case of a typed or pasted colour, or `null` when the text is none. */
export function parseHexColour(text: string): string | null {
  const digits = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text.trim().toLowerCase())?.[1];
  if (digits === undefined) return null;
  return `#${digits.length === 3 ? digits.replace(/./g, '$&$&') : digits}`;
}

/** Splits `#rrggbb`. A grey has no hue of its own and takes `greyHue`. */
export function hsvOf(hex: string, greyHue: number): Hsv {
  const channel = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16) / 255;
  const red = channel(1);
  const green = channel(3);
  const blue = channel(5);
  const brightness = Math.max(red, green, blue);
  const range = brightness - Math.min(red, green, blue);
  if (range === 0) return { hue: greyHue, saturation: 0, brightness };
  const sixths = brightness === red ? (green - blue) / range : brightness === green ? 2 + (blue - red) / range : 4 + (red - green) / range;
  return { hue: (sixths * 60 + 360) % 360, saturation: range / brightness, brightness };
}

export function hexOf({ hue, saturation, brightness }: Hsv): string {
  const channel = (offset: number) => {
    const sixth = (offset + hue / 60) % 6;
    const light = brightness * (1 - saturation * Math.max(0, Math.min(sixth, 4 - sixth, 1)));
    return Math.round(light * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(5)}${channel(3)}${channel(1)}`;
}
