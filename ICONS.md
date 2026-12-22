# Icons

Fylgja's interface icons come from `lucide-react`. The only drawing of its own is the brand mark, which this file describes.

## Origin

The mark is the letter F drawn as a flow, after the owner's idea of a Sankey diagram. A wide and a thin stream run up the stem together; the thin one leaves as the middle arm, the wide one as the top arm. A fylgja accompanies a person, and the two streams travel together before they part. Flat ends and a nearly square inner corner follow IBM Plex Sans, the face of the wordmark beside the mark.

## Rules

- One colour. In the app the mark is `currentColor`; fixed colours appear only in files that a browser or GitHub shows on its own (favicon, app icon, README pictures, social preview).
- One closed, filled path without strokes. Every straight edge sits on a whole unit of the canvas.
- Each stream keeps its width through its bend, which is a quarter circle.
- Stream ends are cut square. The mark carries no second tone and no letters besides its own shape.

## Sizes

One canvas unit is one pixel at the size the drawing is made for.

| Drawing | Canvas | Streams, wide and thin | Top bend, outer and inner radius | Middle bend, outer and inner radius | Used for |
| --- | --- | --- | --- | --- | --- |
| Large | 20 | 4 and 2 | 5 and 1 | 4 and 2 | the app's tile and everything larger |
| Small | 16 | 3 and 2 | 4 and 1 | 3 and 1 | the favicon |

- Large: `M3 18V7A5 5 0 0 1 8 2H18V6H8A1 1 0 0 0 7 7V14A4 4 0 0 1 11 10H15V12H11A2 2 0 0 0 9 14V18Z`
- Small: `M2 14V6A4 4 0 0 1 6 2H14V5H6A1 1 0 0 0 5 6V11A3 3 0 0 1 8 8H12V10H8A1 1 0 0 0 7 11V14Z`
- The app shows the large drawing at 20px inside a 32px tile with radius 6 (`size-8 rounded-md`), so the mark sits at (6, 6) of the tile.
- The favicon is a 16-unit tile with radius 3 that holds the small drawing; the mark fills 12 of its 16 pixels.
- The app icon is a 512-unit square without rounded corners, because the system cuts its own shape. It holds the large drawing at `translate(96 96) scale(16)`, which makes the mark half the square high.
- The social preview is 1280 by 640 and shows the lockup of the sign-in pages at eight times its size: a tile of 256 with radius 48, the large drawing at scale 8, the wordmark at 128px, a gap of 64, and the baseline 48 below the centre line.

## Colours outside the app

These are the Mono scheme's tokens as sRGB.

| Where | Ground | Tile | Mark |
| --- | --- | --- | --- |
| Favicon and README picture on a light page | | `#171717` | `#fafafa` |
| Favicon and README picture on a dark page | | `#e8e8e8` | `#121212` |
| App icon | | `#171717` | `#fafafa` |
| Social preview | `#171717` | `#fafafa` | `#171717` |

## Files made from the drawings

- `frontend/public/favicon.ico` holds PNG entries of 16, 32 and 48 pixels, rendered from `favicon.svg` in its light-page colours.
- `frontend/public/apple-touch-icon.png` is the app icon at 180 pixels.
- `docs/logo/social-preview.png` is the social preview at 1280 by 640. Its wordmark is IBM Plex Sans SemiBold as outlines, taken from `@fontsource/ibm-plex-sans` 5.3.1, so the picture needs no font.
- All three were rendered with resvg (`@resvg/resvg-js` 2.6.2). Render them again whenever a drawing or a colour changes.

## Decisions

- The streams are 4 and 2 wide, not equal. The difference is the Sankey idea; with equal streams the mark reads as a plain F.
- The two streams are fused in the stem. A gap between them fills in at 20px.
- The favicon has its own drawing. The large drawing scaled to 16px puts every edge between two pixels and renders grey.
- Ends are flat and corners sharp. Round ends were tried first and blurred at 20px.
- A literal Sankey with two streams in and two out was drawn and dropped: at 32px it reads as an X.
- The favicon turns to the light tile under `prefers-color-scheme: dark`. `favicon.ico` cannot do that and keeps the dark tile.
- There is no web manifest and no maskable icon, because the app is not installable. They belong to the change that makes it so.
