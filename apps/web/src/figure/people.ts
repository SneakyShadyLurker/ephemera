import { type CastSheetResponse, type FigureSpec, readFigure } from "@ephemera/core";

/** Someone the card describes, with the numbers their figure is built from. */
export interface FigurePerson {
  id: string;
  name: string;
  spec: FigureSpec;
}

/** The people of a card's cast sheet, in the card's order; none before the cast was read. */
export const figurePeople = (response: CastSheetResponse | undefined): FigurePerson[] =>
  (response?.sheet?.entries ?? []).map((entry) => ({
    id: entry.id,
    name: entry.anchor.name,
    spec: readFigure(entry),
  }));
