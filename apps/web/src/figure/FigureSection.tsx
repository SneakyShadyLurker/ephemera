import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { FigureIcon } from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { castSheetQuery } from "../cast/queries.ts";
import { useReworkLocked } from "../rework/session.ts";
import { HELP, SHEET_GRID, sheetLabel } from "../sheet/fields.ts";

/**
 * The character sheet's Figure section: what a figure is and the way to it.
 * Nothing of it loads before it is opened. A Scenario has none (the sheet
 * leaves the section out), and an AI Rework that holds the sheet holds the
 * way out of it, as it does the album's.
 */
export function FigureSection({ id, name }: { id: string | null; name: string }) {
  return (
    <section id="s-figure" aria-labelledby="figure-heading" className={SHEET_GRID}>
      <h2 id="figure-heading" className={sheetLabel("text")}>
        Figure
      </h2>
      {id === null ? (
        <p className={HELP}>Once {name} is saved, the card can be seen as a figure in 3D.</p>
      ) : (
        <FigureEntry id={id} />
      )}
    </section>
  );
}

function FigureEntry({ id }: { id: string }) {
  const locked = useReworkLocked();
  const { data } = useQuery(castSheetQuery(id));
  const several = (data?.sheet?.entries.length ?? 0) > 1;
  const label = (
    <>
      <FigureIcon size={16} />
      {several ? "Open figures" : "Open figure"}
    </>
  );
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className={`${HELP} min-w-0 max-w-help flex-1 basis-60`}>
        The figure uses the card’s measurements and description. Its profile and your edits are
        saved in your encrypted library. Current changes from memory and the open chat apply when
        you view the figure. The 3D simulation runs in this browser.
      </p>
      {locked ? (
        <Button variant="outline" disabled>
          {label}
        </Button>
      ) : (
        <Link
          to="/characters/$id/figure"
          params={{ id }}
          className={buttonVariants({ variant: "outline" })}
        >
          {label}
        </Link>
      )}
    </div>
  );
}
