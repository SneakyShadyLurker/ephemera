import {
  type CastSheetResponse,
  type FigureReading,
  type FigureSpec,
  readFigure,
} from "@ephemera/core";

/** Someone the card describes, with the figure the card's record gives them or why it gives none. */
export interface FigurePerson {
  id: string;
  name: string;
  reading: FigureReading;
}

/** Someone who can be drawn. */
export interface Sitter {
  id: string;
  name: string;
  spec: FigureSpec;
}

/** The people of a card's cast sheet, in the card's order; none before the cast was read. */
export const figurePeople = (response: CastSheetResponse | undefined): FigurePerson[] =>
  (response?.sheet?.entries ?? []).map((entry) => ({
    id: entry.id,
    name: entry.anchor.name,
    reading: readFigure(entry),
  }));

export const sittersOf = (people: readonly FigurePerson[]): Sitter[] =>
  people.flatMap(({ id, name, reading }) => (reading.ok ? [{ id, name, spec: reading.spec }] : []));
