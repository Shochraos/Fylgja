import { createFileRoute } from '@tanstack/react-router';

// Temporary placeholder; Task 5 replaces it with the dashboard inside the shell.
export const Route = createFileRoute('/')({
  component: Home,
});

function Home() {
  return (
    <main className="p-6">
      <h1 className="text-lg font-semibold">Finance Tracker</h1>
    </main>
  );
}
