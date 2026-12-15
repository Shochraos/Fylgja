import { type FormEvent, type ReactNode, useCallback, useId, useRef, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { CardContent, CardFooter } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { FocusReturnContext } from '@/hooks/focus-return';
import { type AdminSettings, type OidcInput, useSaveAdminSettings } from '@/lib/admin-settings';
import { type OidcDraft, type OidcField, oidcProblems, secretRequired } from '@/lib/admin-settings-input';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { AdminCard } from './AdminCard';
import { CopyButton } from './CopyButton';
import { TurnOffSignOnDialog } from './TurnOffSignOnDialog';

// On this page the reason means the issuer, not a sign-in that could not start.
const discoveryFailedMessage = "Finance Tracker could not read the provider's settings at this issuer URL. Check the URL.";

type Stored = AdminSettings['oidc'];

/**
 * Instance settings → Single sign-on: the OIDC provider. The client secret is
 * write-only: the field starts empty, and a save leaves it out when the saved
 * one can stay. Without a public URL there is nothing to set up, only to turn off.
 */
export function SingleSignOnSettings({ settings }: { readonly settings: AdminSettings }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Turn off removes the button that opened its dialog; focus goes to the heading.
  const focusHeading = useCallback(() => heading.current?.focus(), []);
  // A new form after every save and whenever single sign-on is turned on or off, so the secret
  // and the edits start over from the saved settings.
  const [generation, setGeneration] = useState(0);
  const { oidc, publicUrl } = settings;
  const formKey = `${generation}-${oidc === null ? 'off' : 'on'}`;
  const turnOff = oidc === null ? null : <TurnOffSignOnDialog />;
  return (
    <FocusReturnContext value={focusHeading}>
      <AdminCard title="Single sign-on" headingRef={heading}>
        {publicUrl === null ? (
          <>
            <CardContent>
              <Alert variant="warning">
                <AlertDescription>{messageFor('publicUrlMissing')}</AlertDescription>
              </Alert>
            </CardContent>
            {turnOff === null ? null : <CardFooter className="justify-end">{turnOff}</CardFooter>}
          </>
        ) : (
          <SignOnForm
            key={formKey}
            stored={oidc}
            publicUrl={publicUrl}
            turnOff={turnOff}
            onSaved={() => setGeneration((current) => current + 1)}
          />
        )}
      </AdminCard>
    </FocusReturnContext>
  );
}

interface SignOnFormProps {
  readonly stored: Stored;
  readonly publicUrl: string;
  readonly turnOff: ReactNode;
  readonly onSaved: () => void;
}

type Draft = Omit<OidcDraft, 'clientSecret'>;

function draftOf(stored: Stored): Draft {
  return { issuer: stored?.issuer ?? '', clientId: stored?.clientId ?? '', label: stored?.label ?? '' };
}

function SignOnForm({ stored, publicUrl, turnOff, onSaved }: SignOnFormProps) {
  const save = useSaveAdminSettings();
  const saved = draftOf(stored);
  const [draft, setDraft] = useState<Draft>(saved);
  // The secret stays in the field only; this records whether anything was typed.
  const [secretTyped, setSecretTyped] = useState(false);
  const [problems, setProblems] = useState<Partial<Record<OidcField, string>>>({});
  const id = useId();
  const redirectUri = `${publicUrl}/api/auth/oidc/callback`;
  const needsSecret = secretRequired(stored, draft);
  const dirty = secretTyped || draft.issuer !== saved.issuer || draft.clientId !== saved.clientId || draft.label !== saved.label;
  const reason = save.isError ? reasonOf(save.error) : undefined;
  const failure = reason === undefined ? undefined : reason === 'oidcDiscoveryFailed' ? discoveryFailedMessage : messageFor(reason);

  const edit = (field: keyof Draft, value: string) => {
    setProblems(({ [field]: _, ...rest }) => rest);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const secretValue = new FormData(event.currentTarget).get('clientSecret');
    const clientSecret = typeof secretValue === 'string' ? secretValue : '';
    const found = oidcProblems({ ...draft, clientSecret }, needsSecret);
    setProblems(found);
    if (Object.keys(found).length > 0) {
      save.reset();
      return;
    }
    const oidc: OidcInput = {
      issuer: draft.issuer.trim(),
      clientId: draft.clientId.trim(),
      ...(clientSecret === '' ? {} : { clientSecret }),
      label: draft.label.trim(),
    };
    save.mutate({ oidc }, { onSuccess: onSaved });
  };

  const field = (name: OidcField) => {
    const fieldId = `${id}-${name}`;
    const errorId = `${fieldId}-error`;
    const problem = problems[name];
    return {
      id: fieldId,
      errorId,
      problem,
      inputProps: {
        id: fieldId,
        'aria-invalid': problem === undefined ? undefined : true,
        'aria-describedby': problem === undefined ? undefined : errorId,
      },
    };
  };
  const issuer = field('issuer');
  const clientId = field('clientId');
  const secret = field('clientSecret');
  const label = field('label');
  const keepId = `${secret.id}-keep`;

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <CardContent>
        <FieldGroup>
          <Field orientation="horizontal" className="@max-xl/main:flex-col @max-xl/main:items-start">
            <FieldContent className="min-w-0">
              <FieldTitle>Redirect URI</FieldTitle>
              <FieldDescription className="break-all">{redirectUri}</FieldDescription>
            </FieldContent>
            <CopyButton text={redirectUri} label="redirect URI" />
          </Field>
          <Field>
            <FieldLabel htmlFor={issuer.id}>Issuer URL</FieldLabel>
            <Input
              {...issuer.inputProps}
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              value={draft.issuer}
              onChange={(event) => edit('issuer', event.currentTarget.value)}
            />
            {issuer.problem === undefined ? null : <FieldError id={issuer.errorId}>{issuer.problem}</FieldError>}
          </Field>
          <div className="grid gap-5 @xl/main:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={clientId.id}>Client ID</FieldLabel>
              <Input
                {...clientId.inputProps}
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draft.clientId}
                onChange={(event) => edit('clientId', event.currentTarget.value)}
              />
              {clientId.problem === undefined ? null : <FieldError id={clientId.errorId}>{clientId.problem}</FieldError>}
            </Field>
            <Field>
              <FieldLabel htmlFor={secret.id}>Client secret</FieldLabel>
              <Input
                {...secret.inputProps}
                name="clientSecret"
                type="password"
                autoComplete="new-password"
                aria-required={needsSecret}
                aria-describedby={secret.problem === undefined ? (needsSecret ? undefined : keepId) : secret.errorId}
                onChange={(event) => {
                  setProblems(({ clientSecret: _, ...rest }) => rest);
                  setSecretTyped(event.currentTarget.value !== '');
                }}
              />
              {secret.problem === undefined ? null : <FieldError id={secret.errorId}>{secret.problem}</FieldError>}
              {secret.problem === undefined && !needsSecret ? (
                <FieldDescription id={keepId}>Leave empty to keep the saved secret.</FieldDescription>
              ) : null}
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor={label.id}>Provider name</FieldLabel>
            <Input
              {...label.inputProps}
              type="text"
              autoComplete="off"
              value={draft.label}
              aria-describedby={label.problem === undefined ? `${label.id}-hint` : label.errorId}
              onChange={(event) => edit('label', event.currentTarget.value)}
            />
            {label.problem === undefined ? (
              <FieldDescription id={`${label.id}-hint`}>The sign-in button reads "Sign in with" and this name.</FieldDescription>
            ) : (
              <FieldError id={label.errorId}>{label.problem}</FieldError>
            )}
          </Field>
          {failure === undefined ? null : <FailureAlert message={failure} />}
        </FieldGroup>
      </CardContent>
      <CardFooter className="justify-end">
        {turnOff}
        <Button type="submit" aria-disabled={!dirty || save.isPending}>
          {save.isPending ? <Spinner aria-hidden="true" /> : null}
          {save.isPending ? 'Saving' : 'Save'}
        </Button>
      </CardFooter>
    </form>
  );
}
