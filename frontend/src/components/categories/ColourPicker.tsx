import { RadioGroup as RadioGroupPrimitive } from 'radix-ui';
import { type CSSProperties, type MouseEvent, type Ref, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Slider } from '@/components/ui/slider';
import { useAfterPress } from '@/hooks/use-after-press';
import { messageFor } from '@/lib/auth-messages';
import { type ColourDraft, draftColour, draftOf, draftRefused, pickedDraft, typedDraft } from '@/lib/colour-draft';
import { colourText } from '@/lib/colour-names';
import { hexOf } from '@/lib/colour-space';
import { presetColours } from '@/lib/preset-colours';
import { ColourWheel } from './ColourWheel';

// A category's colour: the wheel for hue and saturation, a slider for the brightness beside a swatch, the hex field with
// Reset, then the quick picks as one radio group. Each of them changes only the form's draft. The form saves on Add or
// Save, and never a draft that `draftRefused` refuses.

type GroupName = { readonly 'aria-label': string } | { readonly 'aria-labelledby': string };

type ColourPickerProps = GroupName & {
  readonly value: ColourDraft;
  readonly onValueChange: (draft: ColourDraft) => void;
  /** The colour Reset returns to, `#rrggbb`: the one the form opened with. */
  readonly resetColour: string;
  /** The colours other own categories use, `#rrggbb` in lower case. */
  readonly used: ReadonlySet<string>;
  /** Moves the focus to the wheel's handle when the picker appears. */
  readonly focusOnMount?: boolean;
  /** The hex field, for a form that moves the focus there instead of saving a refused text. */
  readonly hexFieldRef?: Ref<HTMLInputElement>;
  /** A quick pick was clicked with a pointer (arrow keys choose too, without this). */
  readonly onPointerPick?: () => void;
};

export function ColourPicker({
  value,
  onValueChange,
  resetColour,
  used,
  focusOnMount = false,
  hexFieldRef,
  onPointerPick,
  ...name
}: ColourPickerProps) {
  const colour = draftColour(value);
  const { hue, saturation } = value.hsv;
  return (
    <fieldset
      {...name}
      className="flex w-full min-w-0 flex-col gap-3"
      style={{ '--picked-colour': colour, '--brightest-colour': hexOf({ hue, saturation, brightness: 1 }) } as CSSProperties}
    >
      <ColourWheel
        hue={hue}
        saturation={saturation}
        colour={colour}
        onPick={(nextHue, nextSaturation) => onValueChange(pickedDraft({ ...value.hsv, hue: nextHue, saturation: nextSaturation }))}
        used={used}
        focusOnMount={focusOnMount}
      />
      <BrightnessSlider value={value} onValueChange={onValueChange} />
      <HexField value={value} onValueChange={onValueChange} resetColour={resetColour} inputRef={hexFieldRef} />
      <QuickPicks colour={colour} onPick={(hex) => onValueChange(draftOf(hex))} used={used} onPointerPick={onPointerPick} />
    </fieldset>
  );
}

type DraftProps = Pick<ColourPickerProps, 'value' | 'onValueChange'>;

function BrightnessSlider({ value, onValueChange }: DraftProps) {
  const percent = Math.round(value.hsv.brightness * 100);
  return (
    <div className="flex items-center gap-3">
      <span
        data-slot="colour-swatch"
        aria-hidden="true"
        className="size-8 shrink-0 rounded-full border border-category-outline bg-(--picked-colour)"
      />
      {/* Room for the thumb's dot and most of its touch area, which stand over the scale's ends at 0 and 100. */}
      <div className="min-w-0 flex-1 px-2.5 pointer-coarse:px-4">
        <Slider
          min={0}
          max={100}
          step={1}
          value={[percent]}
          onValueChange={([next]) => {
            if (next !== undefined) onValueChange(pickedDraft({ ...value.hsv, brightness: next / 100 }));
          }}
          trackClassName="brightness-scale data-horizontal:h-3"
          rangeClassName="hidden"
          thumbProps={{
            'aria-label': 'Brightness',
            'aria-valuetext': `${percent}%, ${colourText(draftColour(value))}`,
            // One pixel wide, so Radix keeps the thumb's centre where the pointer maps the value. The dot and the touch
            // area stand around that pixel; under a coarse pointer the area is 48 px, so it stays at least 44 px where
            // Firefox snaps the thumb to whole pixels.
            className:
              'group/thumb relative block h-5 w-px outline-hidden select-none after:absolute after:top-1/2 after:left-1/2 after:size-8 after:-translate-1/2 pointer-coarse:after:size-12',
            children: (
              <span className="pointer-events-none absolute top-1/2 left-1/2 size-5 -translate-1/2 rounded-full bg-(--picked-colour) colour-handle ring-ring transition-shadow duration-150 group-focus-visible/thumb:ring-4" />
            ),
          }}
        />
      </div>
    </div>
  );
}

interface HexFieldProps extends DraftProps {
  readonly resetColour: string;
  readonly inputRef: Ref<HTMLInputElement> | undefined;
}

function HexField({ value, onValueChange, resetColour, inputRef }: HexFieldProps) {
  const fieldId = useId();
  const errorId = useId();
  // A half-typed colour is not refused yet: the message waits until the user leaves the field or presses Enter.
  const [typing, setTyping] = useState(false);
  const afterPress = useAfterPress();
  const refused = !typing && draftRefused(value);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <FieldLabel htmlFor={fieldId}>Hex</FieldLabel>
        <Input
          ref={inputRef}
          id={fieldId}
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={value.hexText}
          aria-invalid={refused || undefined}
          aria-describedby={refused ? errorId : undefined}
          onChange={(event) => {
            setTyping(true);
            onValueChange(typedDraft(value, event.target.value));
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') setTyping(false);
          }}
          onBlur={() => {
            afterPress(() => setTyping(false));
            const hexText = draftColour(value);
            if (!draftRefused(value) && hexText !== value.hexText) onValueChange({ ...value, hexText });
          }}
        />
        <Button type="button" variant="outline" onClick={() => onValueChange(draftOf(resetColour))}>
          Reset
        </Button>
      </div>
      {refused ? <FieldError id={errorId}>{messageFor('colourInvalid')}</FieldError> : null}
    </div>
  );
}

interface QuickPicksProps {
  readonly colour: string;
  readonly onPick: (hex: string) => void;
  readonly used: ReadonlySet<string>;
  readonly onPointerPick: (() => void) | undefined;
}

function QuickPicks({ colour, onPick, used, onPointerPick }: QuickPicksProps) {
  return (
    <RadioGroupPrimitive.Root
      aria-label="Preset colours"
      value={presetColours.includes(colour) ? colour : ''}
      onValueChange={onPick}
      loop
      className="mx-auto grid w-fit grid-cols-5 gap-1"
    >
      {presetColours.map((hex) => (
        <RadioGroupPrimitive.Item
          key={hex}
          value={hex}
          aria-label={used.has(hex) ? `${colourText(hex)}, in use` : colourText(hex)}
          onClick={(event: MouseEvent) => {
            // A click Radix starts for an arrow key has no pointer behind it (`detail` 0).
            if (event.detail > 0) onPointerPick?.();
          }}
          className="inline-flex size-8 items-center justify-center rounded-full border border-transparent transition-colors duration-150 hover:border-input data-checked:border-foreground pointer-coarse:size-11"
        >
          <span
            aria-hidden="true"
            className="relative size-5 rounded-full border border-category-outline bg-(--preset-colour)"
            style={{ '--preset-colour': hex } as CSSProperties}
          >
            {used.has(hex) ? (
              <span data-slot="preset-mark" className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full colour-mark" />
            ) : null}
          </span>
        </RadioGroupPrimitive.Item>
      ))}
    </RadioGroupPrimitive.Root>
  );
}
