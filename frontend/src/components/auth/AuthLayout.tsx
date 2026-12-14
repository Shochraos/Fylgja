import type { ReactNode } from 'react';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';

interface AuthLayoutProps {
  /** The page's one `h1`. */
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
}

/** The frame of every screen outside the app: the product mark over one centered card. */
export function AuthLayout({ title, description, children }: AuthLayoutProps) {
  return (
    <main className="flex min-h-svh flex-col items-center px-4 py-10 sm:justify-center">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex items-center gap-2">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="size-5 fill-none stroke-current"
              strokeWidth="2.25"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 7h5v5h5v5h8" />
            </svg>
          </span>
          <span className="text-base font-semibold">Finance Tracker</span>
        </div>
        <Card>
          <CardHeader>
            <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
            {description === undefined ? null : <CardDescription>{description}</CardDescription>}
          </CardHeader>
          <CardContent>{children}</CardContent>
        </Card>
      </div>
    </main>
  );
}
