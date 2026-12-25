import { namesUser } from "@ephemera/core";

/**
 * Beside memory text open to edit, which holds the placeholder as stored: who
 * it stands for. Nothing while none of `texts` holds it.
 */
export function PlayerNote({
  texts,
  persona,
  className,
}: {
  texts: readonly string[];
  /** The persona the story is told to; none reads as "you". */
  persona: string | undefined;
  className: string;
}) {
  if (!texts.some(namesUser)) return null;
  return (
    <p className={className}>
      {"{{user}}"} stands for whoever plays{persona === undefined ? "" : `, now ${persona}`}.
    </p>
  );
}
