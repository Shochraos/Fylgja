import { expect, test } from '@playwright/test';
import { draftOf, draftRefused, pickedDraft, typedDraft } from '../src/lib/colour-draft';
import { colourText } from '../src/lib/colour-names';
import { hexOf, hsvOf, parseHexColour } from '../src/lib/colour-space';

// The colour of a category: its HSV values and hex text, and the names that screen readers hear.

test.describe('the colour rules', () => {
  test('a typed colour is #rrggbb or #rgb, with or without #, in any case, and nothing else', () => {
    for (const text of ['#3b82f6', '3b82f6', '#3B82F6', '3B82f6', ' #3b82f6\n']) expect(parseHexColour(text), text).toBe('#3b82f6');
    for (const text of ['#1af', '1AF']) expect(parseHexColour(text), text).toBe('#11aaff');
    for (const text of ['', '#', '#3b', '#3b82', '#3b82f', '#3b82f60', '#3b82g6', '##3b82f6', '#3b 82f6', 'blue', 'rgb(1, 2, 3)'])
      expect(parseHexColour(text), text).toBeNull();
  });

  test('a colour keeps its hex value through hue, saturation and brightness', () => {
    const known: [string, number, number, number][] = [
      ['#ff0000', 0, 100, 100],
      ['#ffff00', 60, 100, 100],
      ['#008000', 120, 100, 50],
      ['#00ffff', 180, 100, 100],
      ['#4d4d99', 240, 50, 60],
      ['#ff00ff', 300, 100, 100],
      ['#ff0080', 330, 100, 100],
      ['#808080', 0, 0, 50],
      ['#ffffff', 0, 0, 100],
      ['#000000', 0, 0, 0],
    ];
    const rounded = (hex: string) => {
      const { hue, saturation, brightness } = hsvOf(hex, 0);
      return [hex, Math.round(hue), Math.round(saturation * 100), Math.round(brightness * 100)];
    };
    expect(known.map(([hex]) => rounded(hex))).toEqual(known);
    const channels = [0, 1, 26, 127, 128, 200, 254, 255];
    for (const red of channels)
      for (const green of channels)
        for (const blue of channels) {
          const hex = `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
          expect(hexOf(hsvOf(hex, 0))).toBe(hex);
        }
  });

  test('the hue outlives black, white and a typed grey, and a refused text leaves the last colour', () => {
    const blue = draftOf('#3b82f6');
    const black = pickedDraft({ ...blue.hsv, brightness: 0 });
    expect(black.hexText).toBe('#000000');
    expect(pickedDraft({ ...black.hsv, brightness: blue.hsv.brightness }).hexText).toBe('#3b82f6');
    expect(typedDraft(blue, '#fff').hsv).toEqual({ hue: blue.hsv.hue, saturation: 0, brightness: 1 });
    const refused = typedDraft(blue, '#3b82f');
    expect(refused).toEqual({ hsv: blue.hsv, hexText: '#3b82f' });
    expect([draftRefused(refused), draftRefused(blue), draftRefused(typedDraft(blue, '3B8'))]).toEqual([true, false, false]);
  });

  test('a colour is named by its hue, with dark, light and the colours without a hue', () => {
    const names: [string, string][] = [
      ['#ff0000', 'Red'],
      ['#ffa500', 'Orange'],
      ['#ffff00', 'Yellow'],
      ['#80ff00', 'Lime'],
      ['#00ff00', 'Green'],
      ['#00ffaa', 'Teal'],
      ['#00ffff', 'Cyan'],
      ['#3b82f6', 'Blue'],
      ['#8000ff', 'Purple'],
      ['#ff00ff', 'Magenta'],
      ['#ff69b4', 'Pink'],
      ['#ff0011', 'Red'],
      ['#000080', 'Dark blue'],
      ['#cce0ff', 'Light blue'],
      ['#050510', 'Black'],
      ['#808080', 'Grey'],
      ['#ffffff', 'White'],
    ];
    expect(names.map(([hex]) => colourText(hex))).toEqual(names.map(([hex, name]) => `${name}, ${hex}`));
  });
});
