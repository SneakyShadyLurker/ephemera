import { flushSync } from "react-dom";
import { startViewTransitionSafe } from "@/app/view-transition.ts";

/**
 * The shared-element name that carries a picture out of its place into a
 * viewer and back, and the type of that view transition (styles.css), under
 * which the picture is the only named element.
 */
export const VIEWER_TRANSITION = "portrait-viewer";

/** The latest travel each place took part in: a newer one keeps the name a skipped one would clear. */
const latest = new WeakMap<HTMLElement, number>();
let travels = 0;

/**
 * Opens or closes a viewer (`update`, which renders at once) while the art
 * grows out of `place` or settles back into it. The name moves from the art
 * in its place to the viewer's (`data-portrait-travel`, named by the viewer
 * itself) and back inside one view transition. Not React's `<ViewTransition
 * share>`: that pairs a name leaving the tree with one entering it, and the
 * art here stays mounted, holding its place, while the viewer is open;
 * remounting it to make the pair would decode it again. Closing gives
 * `place` focus. Without a place the viewer opens and closes by itself.
 */
export function travel(place: HTMLElement | null, opening: boolean, update: () => void): void {
  if (place === null) {
    update();
    return;
  }
  const run = ++travels;
  latest.set(place, run);
  const settle = () => {
    if (latest.get(place) === run) place.style.viewTransitionName = "";
  };
  if (opening) place.style.viewTransitionName = VIEWER_TRANSITION;
  const transition = startViewTransitionSafe(async () => {
    place.style.viewTransitionName = opening ? "" : VIEWER_TRANSITION;
    flushSync(update);
    if (!opening) {
      place.focus({ preventScroll: true });
      return;
    }
    // Let a cached/revalidating picture decode before WebKit captures the new snapshot.
    const img = document.querySelector<HTMLImageElement>(
      "[data-portrait-viewer] [data-portrait-travel] img",
    );
    if (img) {
      await Promise.race([
        img.decode().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 120)),
      ]);
    }
  }, [VIEWER_TRANSITION]);
  if (transition === null) settle();
  else void transition.finished.finally(settle);
}
