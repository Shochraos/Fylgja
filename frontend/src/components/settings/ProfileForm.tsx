import { type FormEvent, useId, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { FullText } from '@/components/FullText';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Spinner } from '@/components/ui/spinner';
import { messageFor } from '@/lib/auth-messages';
import { formatInstantDay } from '@/lib/format';
import { isLocale, localeExample, localeLabel, locales } from '@/lib/locale-options';
import { isDisplayName, type ProfilePart, type ProfileValues, profileChange, unsavedMessage, useProfileSave } from '@/lib/profile-save';
import { type Me, useMe } from '@/lib/session';
import { PasswordChangeDialog } from './PasswordChangeDialog';
import { ProfilePhoto } from './ProfilePhoto';

type WeekStart = ProfileValues['weekStart'];

const weekStartLabels: Readonly<Record<WeekStart, string>> = { monday: 'Monday', sunday: 'Sunday' };

const weekStarts = Object.keys(weekStartLabels) as readonly WeekStart[];

const isWeekStart = (value: string): value is WeekStart => Object.hasOwn(weekStartLabels, value);

function withoutParts(draft: Partial<ProfileValues>, parts: readonly ProfilePart[]): Partial<ProfileValues> {
  return Object.fromEntries(Object.entries(draft).filter(([part]) => !parts.some((saved) => saved === part))) as Partial<ProfileValues>;
}

function savedValues(me: Me): ProfileValues {
  return { displayName: me.user.displayName, locale: me.preferences.locale, weekStart: me.preferences.weekStart };
}

/** Settings → Profile: photo, name, language and region, week start and password. */
export function ProfileForm() {
  const me = useMe().data;
  if (me === undefined || me === null) return null;
  return <ProfileCard me={me} />;
}

function ProfileCard({ me }: { readonly me: Me }) {
  const save = useProfileSave();
  // Only the fields the user changed; the others show the saved values as they arrive.
  const [draft, setDraft] = useState<Partial<ProfileValues>>({});
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const headingId = useId();
  const id = useId();

  const saved = savedValues(me);
  const values: ProfileValues = { ...saved, ...draft };
  const dirty = values.displayName !== saved.displayName || values.locale !== saved.locale || values.weekStart !== saved.weekStart;
  const result = save.data;
  const alert = result === undefined || result.unsaved.length === 0 ? undefined : unsavedMessage(result);

  const edit = (change: Partial<ProfileValues>) => setDraft((current) => ({ ...current, ...change }));

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const change = profileChange(values, saved);
    // Only spaces around the saved name changed: nothing to send.
    if (Object.keys(change).length === 0) {
      setDraft({});
      return;
    }
    if (change.displayName !== undefined && !isDisplayName(change.displayName)) {
      setNameError(messageFor('displayNameInvalid'));
      return;
    }
    // Saved parts leave the draft and show the saved value; unsaved ones keep what the user chose.
    save.mutate(change, { onSuccess: ({ saved: savedParts }) => setDraft((current) => withoutParts(current, savedParts)) });
  };

  const discard = () => {
    setDraft({});
    setNameError(undefined);
    save.reset();
  };

  const nameId = `${id}-name`;
  const nameErrorId = `${id}-name-error`;
  const regionLabelId = `${id}-region-label`;
  const regionTriggerId = `${id}-region`;
  const regionExampleId = `${id}-region-example`;
  const weekLabelId = `${id}-week-label`;
  const weekTriggerId = `${id}-week`;
  const passwordChangedAt = me.user.passwordChangedAt;

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <CardHeader>
            <h2 id={headingId} className="text-base leading-snug font-semibold">
              Profile
            </h2>
            <CardDescription>How you appear in Fylgja. Only you can see this.</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <ProfilePhoto displayName={me.user.displayName} hasPhoto={me.hasPhoto} />
              <div className="grid gap-5 @xl/main:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor={nameId}>Name</FieldLabel>
                  <Input
                    id={nameId}
                    type="text"
                    autoComplete="name"
                    value={values.displayName}
                    aria-invalid={nameError === undefined ? undefined : true}
                    aria-describedby={nameError === undefined ? undefined : nameErrorId}
                    onChange={(event) => {
                      setNameError(undefined);
                      edit({ displayName: event.currentTarget.value });
                    }}
                  />
                  {nameError === undefined ? null : <FieldError id={nameErrorId}>{nameError}</FieldError>}
                </Field>
              </div>
              <Separator />
              <div className="grid gap-5 @xl/main:grid-cols-2">
                <Field>
                  <FieldLabel id={regionLabelId} htmlFor={regionTriggerId}>
                    Language and region
                  </FieldLabel>
                  <Select
                    value={values.locale}
                    onValueChange={(value) => {
                      if (isLocale(value)) edit({ locale: value });
                    }}
                  >
                    <SelectTrigger
                      id={regionTriggerId}
                      aria-labelledby={`${regionLabelId} ${regionTriggerId}`}
                      aria-describedby={regionExampleId}
                      className="w-full"
                    >
                      <FullText>
                        <SelectValue />
                      </FullText>
                    </SelectTrigger>
                    <SelectContent>
                      {locales.map((locale) => (
                        <SelectItem key={locale} value={locale}>
                          {localeLabel(locale)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldDescription id={regionExampleId}>{localeExample(values.locale)}</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel id={weekLabelId} htmlFor={weekTriggerId}>
                    Week starts on
                  </FieldLabel>
                  <Select
                    value={values.weekStart}
                    onValueChange={(value) => {
                      if (isWeekStart(value)) edit({ weekStart: value });
                    }}
                  >
                    <SelectTrigger id={weekTriggerId} aria-labelledby={`${weekLabelId} ${weekTriggerId}`} className="w-full">
                      <FullText>
                        <SelectValue />
                      </FullText>
                    </SelectTrigger>
                    <SelectContent>
                      {weekStarts.map((weekStart) => (
                        <SelectItem key={weekStart} value={weekStart}>
                          {weekStartLabels[weekStart]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              <Separator />
              {/* On a narrow row the button moves under the text, and the date never breaks. */}
              <Field orientation="horizontal" className="@max-xl/main:flex-col @max-xl/main:items-start">
                <FieldContent>
                  <FieldTitle>Password</FieldTitle>
                  <FieldDescription>
                    {passwordChangedAt === null ? (
                      'Never changed'
                    ) : (
                      <>
                        Last changed on{' '}
                        <span className="whitespace-nowrap">{formatInstantDay(passwordChangedAt, me.preferences.locale)}</span>
                      </>
                    )}
                  </FieldDescription>
                </FieldContent>
                <PasswordChangeDialog username={me.user.username} />
              </Field>
              {alert === undefined ? null : <FailureAlert message={alert} />}
            </FieldGroup>
          </CardContent>
          <Separator />
          <CardFooter className="mt-1 justify-end">
            <Button type="button" variant="outline" aria-disabled={!dirty || save.isPending} onClick={discard}>
              Discard
            </Button>
            <Button type="submit" aria-disabled={!dirty || save.isPending}>
              {save.isPending ? <Spinner aria-hidden="true" /> : null}
              {save.isPending ? 'Saving' : 'Save profile'}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </section>
  );
}
