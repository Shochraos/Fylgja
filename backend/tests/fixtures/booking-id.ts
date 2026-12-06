export function bookingId(id: string | undefined): string {
  if (id === undefined) throw new Error('no booking');
  return id;
}
