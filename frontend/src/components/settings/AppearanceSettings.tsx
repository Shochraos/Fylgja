import { type LucideIcon, MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';
import { useId } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet, FieldTitle } from '@/components/ui/field';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { colourSchemes, isColourScheme, schemeLabels } from '@/lib/colour-schemes';
import { type InstantPreferences, usePreferenceChange } from '@/lib/preference-change';
import { useMe } from '@/lib/session';
import { SchemePreview } from './SchemePreview';

type Theme = InstantPreferences['theme'];

const themeOptions: Readonly<Record<Theme, { readonly label: string; readonly icon: LucideIcon }>> = {
  light: { label: 'Light', icon: SunIcon },
  dark: { label: 'Dark', icon: MoonIcon },
  system: { label: 'Same as device', icon: MonitorIcon },
};

const themes = Object.keys(themeOptions) as readonly Theme[];

const isTheme = (value: string): value is Theme => Object.hasOwn(themeOptions, value);

/** Site settings → Appearance: the account's theme and colour scheme, saved on each choice. */
export function AppearanceSettings() {
  const preferences = useMe().data?.preferences;
  const { change, error, isError } = usePreferenceChange();
  const headingId = useId();
  const themeLegendId = useId();
  const schemeLegendId = useId();
  const choiceId = useId();
  if (preferences === undefined) return null;

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            Appearance
          </h2>
          <CardDescription>Saved to your account.</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <FieldSet>
              <FieldLegend id={themeLegendId} variant="label">
                Theme
              </FieldLegend>
              <RadioGroup
                aria-labelledby={themeLegendId}
                value={preferences.theme}
                onValueChange={(value) => {
                  if (isTheme(value)) change({ theme: value });
                }}
                className="grid @xl/main:grid-cols-3"
              >
                {themes.map((theme) => {
                  const { label, icon: Icon } = themeOptions[theme];
                  const id = `${choiceId}-theme-${theme}`;
                  return (
                    <FieldLabel key={theme} htmlFor={id}>
                      <Field orientation="horizontal">
                        <RadioGroupItem value={theme} id={id} />
                        <Icon aria-hidden="true" strokeWidth={1.75} />
                        <FieldTitle>{label}</FieldTitle>
                      </Field>
                    </FieldLabel>
                  );
                })}
              </RadioGroup>
            </FieldSet>
            <FieldSet>
              <FieldLegend id={schemeLegendId} variant="label">
                Colour scheme
              </FieldLegend>
              <FieldDescription>Each scheme has a light and a dark variant. The theme above decides which one shows.</FieldDescription>
              <RadioGroup
                aria-labelledby={schemeLegendId}
                value={preferences.colourScheme}
                onValueChange={(value) => {
                  if (isColourScheme(value)) change({ colourScheme: value });
                }}
                className="grid grid-cols-2 @2xl/main:grid-cols-3"
              >
                {colourSchemes.map((scheme) => {
                  const { name, variants } = schemeLabels[scheme];
                  const id = `${choiceId}-scheme-${scheme}`;
                  return (
                    <FieldLabel key={scheme} htmlFor={id}>
                      <Field>
                        <SchemePreview scheme={scheme} />
                        <Field orientation="horizontal">
                          <RadioGroupItem value={scheme} id={id} />
                          <FieldContent>
                            <FieldTitle>{name}</FieldTitle>
                            <FieldDescription>{variants}</FieldDescription>
                          </FieldContent>
                        </Field>
                      </Field>
                    </FieldLabel>
                  );
                })}
              </RadioGroup>
            </FieldSet>
            {isError ? <FailureAlert message={messageFor(reasonOf(error))} /> : null}
          </FieldGroup>
        </CardContent>
      </Card>
    </section>
  );
}
