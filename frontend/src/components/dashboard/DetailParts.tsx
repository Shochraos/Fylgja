import { Fragment } from 'react';

/**
 * A card's description from its parts, "ING · Checking · ••3000": the line wraps only between parts, and a no-break
 * space keeps each dot with the part before it.
 */
export function DetailParts({ parts }: { readonly parts: readonly string[] }) {
  return parts.map((part, index) => (
    <Fragment key={part}>
      {index === 0 ? null : '\u00a0· '}
      <span className="whitespace-nowrap">{part}</span>
    </Fragment>
  ));
}
