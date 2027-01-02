import { type Hsv, hexOf, hsvOf, parseHexColour } from './colour-space';

// What a category form holds while its colour is edited. The three values are kept beside the hex text, because black and
// white have no hue in their hex value, and because a refused text stays in the field beside the last colour.

export interface ColourDraft {
  /** The colour the wheel, the slider and the swatch show. */
  readonly hsv: Hsv;
  /** What the hex field shows. */
  readonly hexText: string;
}

/** A form's start on a stored colour, `#rrggbb`. */
export function draftOf(hex: string): ColourDraft {
  return { hsv: hsvOf(hex, 0), hexText: hex };
}

/** The draft after a change on the wheel or the slider. */
export function pickedDraft(hsv: Hsv): ColourDraft {
  return { hsv, hexText: hexOf(hsv) };
}

/** The draft after the hex field's text changed: a valid text sets the colour, and a grey one keeps the hue. */
export function typedDraft({ hsv }: ColourDraft, hexText: string): ColourDraft {
  const hex = parseHexColour(hexText);
  return { hsv: hex === null ? hsv : hsvOf(hex, hsv.hue), hexText };
}

/** Whether the hex field holds a text that is no colour; the form must not be sent then. */
export function draftRefused({ hexText }: ColourDraft): boolean {
  return parseHexColour(hexText) === null;
}

/** The colour the draft shows, `#rrggbb` in lower case. */
export function draftColour({ hsv }: ColourDraft): string {
  return hexOf(hsv);
}
