import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { type Picture, pictureLabel } from "@ephemera/core";
import { useQueryClient } from "@tanstack/react-query";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useFormFactor } from "@/app/form-factor.ts";
import { InlineStatus } from "@/app/NoticeCard.tsx";
import { scrollBehavior } from "@/app/reduced-motion.ts";
import { CloseIcon, DeleteIcon, ExportIcon } from "@/components/icons";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Drawer,
  DrawerCloseIcon,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { cn } from "@/lib/cn";
import { toldTo } from "../chat/story-text.ts";
import { LEAF_EDGE } from "../portraits/Portrait.tsx";
import { StepButton } from "../portraits/PortraitViewer.tsx";
import { VIEWER_TRANSITION } from "../portraits/travel.ts";
import { ExportLink } from "../signin/ExportLink.tsx";
import { AlbumImage } from "./AlbumImage.tsx";
import { CaptionField } from "./CaptionField.tsx";
import { type CaptionHandle, createLeaving } from "./leaving.ts";
import type { AlbumPage } from "./pages.ts";
import { deletePictures, outcomeText } from "./queries.ts";

/*
 * One picture of the album lifted off its page: the print, lit by its own
 * light, and beside it what the character remembers of the scene. On desktop
 * the two are facing pages; elsewhere the print takes the window and the
 * words wait at its foot. The whole album lies in one row behind the print's
 * window, so a swipe, an arrow key and the buttons all turn the same pages.
 */

const painted = new Intl.DateTimeFormat("en", { dateStyle: "long", timeStyle: "short" });

/** A picture and the page it is on. */
export interface Leaf {
  picture: Picture;
  page: AlbumPage;
}

/** Whether a key press belongs to the field it was made in: arrows there move the caret. */
const inField = ({ target }: KeyboardEvent) =>
  target instanceof HTMLElement && target.closest("textarea, input") !== null;

export function AlbumViewer({
  characterId,
  name,
  persona,
  leaves,
  start,
  onClose,
  returnTo,
}: {
  characterId: string;
  name: string;
  /** Whom the memories are told to. */
  persona: string | undefined;
  /** Every picture, in the album's order. */
  leaves: readonly Leaf[];
  /** The picture it opens on; null while it is closed. */
  start: string | null;
  /** Closes it on the picture shown last, whose place takes it back. */
  onClose: (shown: string | null) => void;
  /** Where focus goes once it has closed. */
  returnTo: (shown: string | null) => HTMLElement | null;
}) {
  const last = useRef<string | null>(null);
  const track = useRef<HTMLElement>(null);
  const [leaving] = useState(() => createLeaving({ current: null }));
  const close = async () => {
    if (await leaving.settled()) onClose(last.current);
  };
  const open = start !== null && leaves.length > 0;
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => !next && void close()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          data-slot="viewer-scrim"
          className="fixed inset-0 z-(--z-overlay) bg-canvas transition-opacity duration-(--duration-arrive) ease-fade data-ending-style:opacity-0 data-starting-style:opacity-0"
        />
        <DialogPrimitive.Popup
          render={(props, state) => <div {...props} inert={!state.open} />}
          data-portrait-viewer=""
          // Neither its caption nor a button: the arrow keys turn the pages at once.
          initialFocus={track}
          finalFocus={() => returnTo(last.current) ?? true}
          className="fixed inset-0 z-(--z-overlay) overflow-hidden outline-none"
        >
          {open && (
            <Spread
              characterId={characterId}
              name={name}
              persona={persona}
              leaves={leaves}
              start={start}
              track={track}
              leaving={leaving}
              onShown={(id) => {
                last.current = id;
              }}
            />
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Where a picture stands in the row, or the nearest place left once it is gone. */
function usePlace(leaves: readonly Leaf[], start: string) {
  const indexOf = (id: string) => leaves.findIndex(({ picture }) => picture.id === id);
  const [place, setPlace] = useState(() => ({ id: start, at: Math.max(0, indexOf(start)) }));
  const found = indexOf(place.id);
  const at = found === -1 ? Math.min(place.at, leaves.length - 1) : found;
  // The neighbour that took its place is the one shown from here on, wherever it moves.
  const id = leaves[at]?.picture.id ?? place.id;
  if (id !== place.id || at !== place.at) setPlace({ id, at });
  const turnTo = (index: number) => {
    const leaf = leaves[index];
    if (leaf !== undefined) setPlace({ id: leaf.picture.id, at: index });
  };
  return { at, turnTo };
}

function Spread({
  characterId,
  name,
  persona,
  leaves,
  start,
  track,
  leaving,
  onShown,
}: {
  characterId: string;
  name: string;
  persona: string | undefined;
  leaves: readonly Leaf[];
  start: string;
  /** The row of pictures, which holds focus at first: the arrow keys turn its pages. */
  track: RefObject<HTMLElement | null>;
  leaving: ReturnType<typeof createLeaving>;
  onShown: (id: string) => void;
}) {
  const facing = useFormFactor() === "desktop";
  const { at, turnTo } = usePlace(leaves, start);
  /** The place a step is on its way to, so quick presses add up and its picture is there on arrival. */
  const [aim, setAim] = useState(at);
  const [details, setDetails] = useState(false);
  /** The picture the open question is about: the one shown, or there is no question. */
  const [asked, setAsked] = useState<string | null>(null);
  /** Why the last download or deletion of a picture did not happen, said beside that one alone. */
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  const queryClient = useQueryClient();
  const count = leaves.length;

  const slide = (index: number) => track.current?.children[index] as HTMLElement | undefined;
  // Answers nothing: a scroll's own answer, a promise in newer browsers, is no effect's cleanup.
  const lay = (index: number, behavior: ScrollBehavior) => {
    void track.current?.scrollTo({ left: slide(index)?.offsetLeft ?? 0, behavior });
  };
  // Before the first paint, once a picture left, joined or moved in the row, and as the layout
  // changes: the row stands at the picture its words are about, without travel.
  const order = leaves.map(({ picture: own }) => own.id).join();
  const [laid, setLaid] = useState(order);
  if (order !== laid) {
    setLaid(order);
    setAim(at);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: a turned page has scrolled there itself.
  useLayoutEffect(() => lay(at, "instant"), [order, facing]);

  const leaf = leaves[at] as Leaf;
  const { picture, page } = leaf;
  useLayoutEffect(() => onShown(picture.id), [picture.id, onShown]);

  // Deleted elsewhere, or the row was still on its way to another: that one was not asked about.
  if (asked !== null && asked !== picture.id) setAsked(null);

  // Its page goes with it, so the question stands outside: focus then has the row to return to.
  const remove = async (id: string) => {
    setNotice(null);
    const outcome = await deletePictures(queryClient, characterId, [id]);
    if (outcome !== "done") {
      return setNotice({ id, text: outcomeText(outcome, "Not deleted. Try again.") });
    }
    setDetails(false);
    track.current?.focus({ preventScroll: true });
  };

  /** Whether the row is on its way: a caption's save sets off once with it, to be there first. */
  const moving = useRef(false);
  const depart = () => {
    if (moving.current) return;
    moving.current = true;
    if (!leaving.free()) void leaving.caption.current?.settle();
  };
  /**
   * The page the row came to rest on: only then do its words, its light and its place follow, all
   * at once, so what stands beside a picture is never another's. A caption not saved by then takes
   * the row back to its picture.
   */
  const rest = () => {
    const row = track.current;
    moving.current = false;
    if (row === null) return;
    const step = (slide(1)?.offsetLeft ?? 0) - (slide(0)?.offsetLeft ?? 0);
    const index = step === 0 ? 0 : Math.round(row.scrollLeft / step);
    if (index === at || leaving.free()) {
      setAim(index);
      if (index !== at) turnTo(index);
      return;
    }
    setAim(at);
    lay(at, scrollBehavior());
    void leaving.settled();
  };
  const step = async (by: -1 | 1) => {
    const next = aim + by;
    if (next < 0 || next >= count || !(await leaving.settled())) return;
    setAim(next);
    lay(next, scrollBehavior());
  };

  const title =
    page.memory === null ? pictureLabel(picture, name) : toldTo(page.memory.title, persona);
  const when = painted.format(picture.createdAt);
  const steps = { at: aim, count };
  const words = (
    <Words
      key={picture.id}
      characterId={characterId}
      name={name}
      persona={persona}
      leaf={leaf}
      caption={leaving.caption}
      notice={notice?.id === picture.id ? notice.text : null}
      onNotice={(text) => setNotice({ id: picture.id, text })}
      onDelete={() => setAsked(picture.id)}
    />
  );
  const position = (
    <p className="min-w-14 text-center text-note text-reed tabular-nums">
      <span aria-hidden="true">
        {aim + 1} / {count}
      </span>
      <span role="status" className="sr-only">
        {`${title}, ${when}, picture ${at + 1} of ${count}`}
      </span>
    </p>
  );
  const stepper = count > 1 && (
    <div className="-mx-2 flex items-center">
      <StepButton by={-1} steps={steps} onStep={(by) => void step(by)} />
      {position}
      <StepButton by={1} steps={steps} onStep={(by) => void step(by)} />
    </div>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the dialog's arrow keys, beside its buttons.
    <div
      onKeyDown={(event) => {
        const by = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
        // A question's keys reach here through it, as a drawer's do.
        if (by === 0 || details || asked !== null || inField(event)) return;
        event.preventDefault();
        void step(by);
      }}
      className={cn(
        "isolate flex size-full",
        facing
          ? "items-center justify-center gap-(--gap-presence) px-10 [--print:min(calc((100dvh-5rem)*2/3),calc(100vw-22rem-var(--gap-presence)-9rem))]"
          : "flex-col pt-[calc(4.25rem+env(safe-area-inset-top))] [--print:min(calc(100vw-2rem),calc((100dvh-13.5rem-env(safe-area-inset-top)-var(--safe-bottom))*2/3))]",
      )}
    >
      <div
        className={cn(
          "relative",
          facing ? "w-(--print) shrink-0" : "grid min-h-0 w-full flex-1 items-center",
        )}
      >
        <Light picture={picture} />
        <section
          ref={track}
          aria-label="Pictures of the album"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: what scrolls takes the keyboard.
          tabIndex={0}
          onScroll={depart}
          onScrollEnd={rest}
          className={cn(
            "relative z-(--z-raised) flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain outline-offset-4 [scrollbar-width:none] focus-visible:outline-1",
            facing && "gap-4 rounded-xl shadow-overlay",
          )}
        >
          {leaves.map(({ picture: own }, index) => (
            <Print
              key={own.id}
              picture={own}
              label={index === at ? `${title}, ${when}` : null}
              near={Math.min(Math.abs(index - at), Math.abs(index - aim)) <= 1}
            />
          ))}
        </section>
      </div>
      {facing ? (
        // A page of solid canvas at the window's height, its edge feathered over the light, so the
        // words keep their contrast and the light falls off evenly beside them.
        <div className="relative flex w-88 shrink-0 flex-col justify-center self-stretch bg-canvas py-10 before:absolute before:inset-y-0 before:right-full before:w-(--gap-presence) before:bg-linear-to-l before:from-canvas before:to-transparent">
          <div className="-mx-2 min-h-0 overflow-y-auto px-2 py-1">{words}</div>
          {stepper && <div className="shrink-0 pt-6">{stepper}</div>}
        </div>
      ) : (
        <footer className="relative grid shrink-0 gap-2 bg-canvas px-4 pt-3 pb-[calc(0.75rem+var(--safe-bottom))] shadow-[0_0_1.5rem_1rem_var(--canvas)]">
          <div className="grid min-h-11 content-center text-center">
            <p className="truncate font-semibold font-story text-ink text-lead">{title}</p>
            <p className="truncate text-meta text-reed">{when}</p>
          </div>
          <div className="grid h-11 grid-cols-[1fr_auto_1fr] items-center">
            <div className="col-start-2">{stepper}</div>
            <Button
              variant="outline"
              className="col-start-3 justify-self-end"
              aria-haspopup="dialog"
              onClick={() => setDetails(true)}
            >
              Details
            </Button>
          </div>
          <Drawer
            open={details}
            onOpenChange={(next) => {
              if (next) setDetails(true);
              else void leaving.settled().then((left) => left && setDetails(false));
            }}
            showSwipeHandle
            keyboardAware
          >
            <DrawerContent>
              <DrawerHeader>
                <DrawerTitle>Details</DrawerTitle>
                <DrawerCloseIcon label="Close details" />
              </DrawerHeader>
              <div className="min-h-0 overflow-y-auto px-5 pt-3 pb-[calc(1.25rem+var(--safe-bottom))]">
                {words}
              </div>
            </DrawerContent>
          </Drawer>
        </footer>
      )}
      <ConfirmDialog
        open={asked !== null}
        onOpenChange={(next) => !next && setAsked(null)}
        title="Delete this picture?"
        description={`It leaves ${name}'s album for good.`}
        confirm="Delete picture"
        onConfirm={() => asked !== null && void remove(asked)}
      />
      <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
      <DialogPrimitive.Close
        aria-label="Close the picture"
        className={cn(
          buttonVariants({ variant: "outline", size: "icon" }),
          "fixed top-[calc(1rem+env(safe-area-inset-top))] right-[calc(1rem+env(safe-area-inset-right))] rounded-full bg-surface shadow-overlay",
        )}
      >
        <CloseIcon size={20} />
      </DialogPrimitive.Close>
    </div>
  );
}

/** One place in the row; its picture is there while the row is near it. */
function Print({
  picture,
  label,
  near,
}: {
  picture: Picture;
  /** Its name while it is the one shown. */
  label: string | null;
  near: boolean;
}) {
  return (
    <div className="grid w-full shrink-0 snap-center snap-always place-items-center">
      <div
        {...(label === null
          ? { "aria-hidden": true }
          : {
              role: "img",
              "aria-label": label,
              "data-portrait-travel": "",
              style: { viewTransitionName: VIEWER_TRANSITION },
            })}
        className={cn(
          "relative isolate aspect-[2/3] w-(--print) overflow-hidden rounded-xl bg-surface-hover",
          LEAF_EDGE,
        )}
      >
        {near && (
          <>
            <AlbumImage picture={picture} size="preview" instant />
            <AlbumImage picture={picture} size="full" quiet />
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The picture's own light on the canvas around it: its preview, blurred past
 * any shape. It moves on only once a page came to rest, one light rising over
 * the other.
 */
function Light({ picture }: { picture: Picture }) {
  const [lit, setLit] = useState<readonly Picture[]>([picture]);
  if (lit.at(-1)?.id !== picture.id) setLit([...lit.slice(-1), picture]);
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute top-1/2 left-1/2 aspect-[2/3] w-(--print) -translate-1/2 scale-115 opacity-45 blur-[4rem] saturate-150 dark:opacity-50"
    >
      {lit.map((own) => (
        <AlbumImage key={own.id} picture={own} size="preview" quiet />
      ))}
    </div>
  );
}

/** The facing page: the scene as it is remembered, the owner's caption, and what can be done with the print. */
function Words({
  characterId,
  name,
  persona,
  leaf: { picture, page },
  caption,
  notice,
  onNotice,
  onDelete,
}: {
  characterId: string;
  name: string;
  persona: string | undefined;
  leaf: Leaf;
  caption: RefObject<CaptionHandle | null>;
  /** Why the last download or deletion did not happen. */
  notice: string | null;
  onNotice: (notice: string) => void;
  onDelete: () => void;
}) {
  const { memory } = page;
  const label = pictureLabel(picture, name);
  let heading: ReactNode = label;
  if (memory !== null) heading = toldTo(memory.title, persona);
  return (
    <div className="grid gap-5 fade-quick">
      <div className="grid gap-1.5">
        <h2 className="text-balance font-semibold font-story text-band text-ink">{heading}</h2>
        <p className="text-note text-reed">
          {memory !== null && `${label}, `}
          {painted.format(picture.createdAt)}
        </p>
      </div>
      <CaptionField characterId={characterId} picture={picture} handle={caption} />
      {memory !== null && memory.summary !== "" && (
        <p className="whitespace-pre-line text-pretty font-story text-narration text-turn">
          {toldTo(memory.summary, persona)}
        </p>
      )}
      <div className="-mx-2 flex flex-wrap items-center gap-1">
        <ExportLink
          file={{ kind: "picture", id: picture.id }}
          name={picture.caption || label}
          onError={onNotice}
          className={cn(buttonVariants({ variant: "quiet" }), "px-2")}
        >
          <ExportIcon size={16} />
          Download picture
        </ExportLink>
        <Button variant="remove" className="px-2" onClick={onDelete}>
          <DeleteIcon size={16} />
          Delete
        </Button>
      </div>
      {notice !== null && (
        <InlineStatus tone="error" as="p" role="alert">
          {notice}
        </InlineStatus>
      )}
    </div>
  );
}
