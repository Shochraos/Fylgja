import { DownloadIcon } from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldTitle } from '@/components/ui/field';

// `GET /api/export/bookings` answers the CSV as an attachment; the browser
// downloads it with the session cookie, so the link needs no script.
const bookingsExportPath = '/api/export/bookings';

/** Site settings → Your data: the CSV export of the user's bookings. */
export function DataSettings() {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            Your data
          </h2>
          <CardDescription>Everything is stored on your own server</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldTitle>Export</FieldTitle>
                <FieldDescription>All transactions and categories as a CSV file</FieldDescription>
              </FieldContent>
              <Button asChild variant="outline" size="sm">
                <a href={bookingsExportPath} download>
                  <DownloadIcon aria-hidden="true" strokeWidth={1.75} />
                  Export CSV
                </a>
              </Button>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>
    </section>
  );
}
