/** The route's one `h1`, in the header. */
export function PageTitle({ title }: { readonly title: string }) {
  return <h1 className="min-w-0 flex-1 truncate px-1 text-xl font-semibold tracking-tight md:px-2">{title}</h1>;
}
