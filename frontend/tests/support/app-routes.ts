// Every signed-in route of the app shell with its page title (the header's h1).
// The shell-wide checks and the shell's product ID banner run over this list, so a new page belongs here.
export const appRoutes = [
  { path: '/', title: 'Dashboard' },
  { path: '/categories', title: 'Categories' },
  { path: '/forecast', title: 'Forecast' },
  { path: '/goals', title: 'Goals' },
  { path: '/settings/profile', title: 'Settings' },
  { path: '/settings/site', title: 'Settings' },
  { path: '/settings/banks', title: 'Settings' },
  { path: '/admin/instance', title: 'Administration' },
  { path: '/admin/users', title: 'Administration' },
] as const;
