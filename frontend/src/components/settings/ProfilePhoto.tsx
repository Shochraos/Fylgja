import { type ChangeEvent, useId, useRef, useState } from 'react';
import { UserAvatar } from '@/components/shell/UserAvatar';
import { Button } from '@/components/ui/button';
import { FieldDescription, FieldError } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { checkPhotoFile } from '@/lib/photo-file';
import { usePhotoRemoval, usePhotoUpload } from '@/lib/profile';

interface ProfilePhotoProps {
  readonly displayName: string;
  readonly hasPhoto: boolean;
}

/** The profile's avatar with "Upload a photo" and "Remove"; each change saves on its own. */
export function ProfilePhoto({ displayName, hasPhoto }: ProfilePhotoProps) {
  const upload = usePhotoUpload();
  const removal = usePhotoRemoval();
  const fileInput = useRef<HTMLInputElement>(null);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const id = useId();
  const busy = upload.isPending || removal.isPending;

  const failure = upload.isError ? upload.error : removal.isError ? removal.error : undefined;
  const message = refusal ?? (failure === undefined ? undefined : messageFor(reasonOf(failure)));
  const messageId = `${id}-message`;

  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    // Cleared, so choosing the same file again still counts as a change.
    input.value = '';
    if (file === undefined) return;
    upload.reset();
    removal.reset();
    const checked = await checkPhotoFile(file);
    if ('refused' in checked) {
      setRefusal(messageFor(checked.refused));
      return;
    }
    setRefusal(undefined);
    upload.mutate(checked.photo);
  };

  const remove = () => {
    setRefusal(undefined);
    upload.reset();
    removal.mutate();
  };

  return (
    <div className="flex items-center gap-4">
      <UserAvatar displayName={displayName} hasPhoto={hasPhoto} large />
      <div className="flex flex-col items-start gap-1.5">
        <input ref={fileInput} type="file" accept="image/png,image/jpeg" hidden tabIndex={-1} onChange={(event) => void choose(event)} />
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-disabled={busy}
            aria-describedby={messageId}
            onClick={() => fileInput.current?.click()}
          >
            {upload.isPending ? <Spinner aria-hidden="true" /> : null}
            {upload.isPending ? 'Uploading' : 'Upload a photo'}
          </Button>
          {hasPhoto ? (
            <Button type="button" variant="ghost" size="sm" aria-disabled={busy} aria-label="Remove photo" onClick={remove}>
              {removal.isPending ? <Spinner aria-hidden="true" /> : null}
              {removal.isPending ? 'Removing' : 'Remove'}
            </Button>
          ) : null}
        </div>
        {message === undefined ? (
          <FieldDescription id={messageId}>PNG or JPG, up to 2 MB</FieldDescription>
        ) : (
          <FieldError id={messageId}>{message}</FieldError>
        )}
      </div>
    </div>
  );
}
