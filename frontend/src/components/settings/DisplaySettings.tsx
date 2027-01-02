import { useId } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { FullText } from '@/components/FullText';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type InstantPreferences, usePreferenceChange } from '@/lib/preference-change';
import { useMe } from '@/lib/session';
import type { StartPage } from '@/lib/start-page';

type DisplaySwitch = keyof Pick<InstantPreferences, 'hideAmounts' | 'compactTables'>;

const displaySwitches: ReadonlyArray<{ readonly key: DisplaySwitch; readonly label: string; readonly description: string }> = [
  {
    key: 'hideAmounts',
    label: 'Hide amounts',
    description: 'Show •••• instead of amounts on the Dashboard, Categories, Forecast and Goals pages',
  },
  { key: 'compactTables', label: 'Compact tables', description: 'Show more transactions per screen' },
];

const startPageLabels: Readonly<Record<StartPage, string>> = {
  dashboard: 'Dashboard',
  categories: 'Categories',
  forecast: 'Forecast',
};

const startPages = Object.keys(startPageLabels) as readonly StartPage[];

const isStartPage = (value: string): value is StartPage => Object.hasOwn(startPageLabels, value);

/** Site settings → Display: hidden amounts, compact tables and the start page, saved on each change. */
export function DisplaySettings() {
  const preferences = useMe().data?.preferences;
  const { change, error, isError } = usePreferenceChange();
  const headingId = useId();
  const controlId = useId();
  if (preferences === undefined) return null;

  const startLabelId = `${controlId}-start-label`;
  const startTriggerId = `${controlId}-start`;

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            Display
          </h2>
          <CardDescription>Saved to your account.</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            {displaySwitches.map(({ key, label, description }) => {
              const id = `${controlId}-${key}`;
              return (
                <Field key={key} orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor={id}>{label}</FieldLabel>
                    <FieldDescription>{description}</FieldDescription>
                  </FieldContent>
                  <Switch id={id} checked={preferences[key]} onCheckedChange={(checked) => change({ [key]: checked })} />
                </Field>
              );
            })}
            <Field>
              <FieldLabel id={startLabelId} htmlFor={startTriggerId}>
                Start page
              </FieldLabel>
              <Select
                value={preferences.startPage}
                onValueChange={(value) => {
                  if (isStartPage(value)) change({ startPage: value });
                }}
              >
                <SelectTrigger id={startTriggerId} aria-labelledby={`${startLabelId} ${startTriggerId}`} className="w-full @xl/main:w-64">
                  <FullText>
                    <SelectValue />
                  </FullText>
                </SelectTrigger>
                <SelectContent>
                  {startPages.map((page) => (
                    <SelectItem key={page} value={page}>
                      {startPageLabels[page]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {isError ? <FailureAlert message={messageFor(reasonOf(error))} /> : null}
          </FieldGroup>
        </CardContent>
      </Card>
    </section>
  );
}
