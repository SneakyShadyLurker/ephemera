import { useRef } from "react";
import { useFormFactor } from "@/app/form-factor.ts";
import { LamplightRim } from "@/components/lamplight.tsx";
import { cn } from "@/lib/cn";
import { FullPortrait, Leaf, Portrait } from "../portraits/Portrait.tsx";
import { PortraitViewer } from "../portraits/PortraitViewer.tsx";
import { useSetting } from "../settings/settings.ts";
import { CastPanel } from "./Cast.tsx";
import { useCastVisible } from "./cast-ui.ts";
import { useChatCharacter } from "./character.ts";
import { SceneButton } from "./Scene.tsx";
import { useChat } from "./session.ts";

/**
 * The portrait's column in each placement: the button under it takes the same width. Once the
 * story is wider than the prose's measure, the float grows into the width the measure leaves,
 * less the gap, up to its widest column. The float is never wider than a 2:3 leaf
 * `--portrait-tallest` high, so a short reply beside it stays in view.
 */
const COLUMN = {
  float:
    "w-[min(--spacing(28),calc(var(--portrait-tallest)*2/3))] desktop:w-[min(--spacing(40),calc(var(--portrait-tallest)*2/3))] @story-column/story:w-[min(clamp(--spacing(40),calc(100cqi-var(--container-story)-var(--gap-presence)),var(--container-portrait)),calc(var(--portrait-tallest)*2/3))]",
  band: "w-24",
} as const;

/**
 * The character, present once. Tablet and desktop: the portrait floats at the
 * head of the latest reply shown, or of the story while there is none, so
 * that reply's text wraps around it and it moves down the story with each new
 * reply; the header names the character. Phones: a band at the latest reply
 * that scrolls away, after which the header carries a small portrait; without
 * art, the name alone in the story face. The pending turn takes its place
 * immediately, without replaying an imported portrait's entrance.
 * With a ComfyUI address saved, Picture this scene sits under the portrait,
 * or in its place without one. The cast's roster follows, in the float's
 * column or across the band, whenever it has someone to list, portrait or not.
 */
export function Presence({
  placement,
  inReply = false,
}: {
  placement: "float" | "band";
  inReply?: boolean;
}) {
  const character = useChatCharacter();
  const desktop = useFormFactor() === "desktop";
  const pictures = useSetting((settings) => settings.comfyuiBaseUrl) !== "";
  const cast = useCastVisible();
  const portraitColumn = useRef<HTMLDivElement>(null);
  if (character === undefined) return null;
  const name = character.name;

  const size = placement === "float" && desktop ? "full" : "fit";
  const portrait = character.portrait !== null && (
    // On phones the band's portrait drives the header's: its exit is a view timeline.
    <div
      className={cn(
        "relative isolate shrink-0",
        placement === "band" && "[view-timeline:--presence_block]",
      )}
    >
      <PortraitViewer
        label={`Portrait of ${name}`}
        art={<FullPortrait id={character.id} version={character.portrait} shown={size} />}
        className={COLUMN[placement]}
      >
        <Portrait
          id={character.id}
          name={character.name}
          version={character.portrait}
          size={size}
          className="shadow-leaf"
          // The chat's one portrait: there whenever the story is scrolled back to it.
          lazy={false}
        />
      </PortraitViewer>
      {/* The reply's one light on tablet and desktop; phones carry it on the nameplate's hairline. */}
      {placement === "float" && <ReplyRim />}
    </div>
  );

  // After the portrait's viewer in the tab order.
  const roster = placement === "float" && cast;
  const column = (portrait || pictures || roster) && (
    <div ref={portraitColumn} className={cn("grid shrink-0 gap-2", COLUMN[placement])}>
      {portrait}
      {pictures && <SceneButton wide={placement === "float"} />}
      {roster && <CastPanel placement="float" />}
    </div>
  );

  if (placement === "float") {
    return (
      column && (
        <div
          key={character.id}
          data-presence=""
          className="float-left mt-1 mr-8 mb-4 desktop:mr-(--gap-presence) @story-column/story:mr-(--gap-presence)"
        >
          {column}
        </div>
      )
    );
  }
  if (inReply && portrait) {
    return (
      <div key={character.id} data-presence="" className="flex items-start gap-4 pb-4">
        {column}
        <div className="min-w-0 flex-1">
          <CastPanel placement="band" portraitColumn={portraitColumn} />
        </div>
      </div>
    );
  }
  const head = portrait ? (
    <div className="flex items-end gap-4">
      {column}
      {/* Level with the portrait's foot, above the button under it. */}
      <p
        aria-hidden="true"
        className={cn(
          "min-w-0 break-words font-story text-band text-narration",
          BAND_NAME,
          pictures && "mb-11 touch:mb-13",
        )}
      >
        {name}
      </p>
    </div>
  ) : pictures ? (
    <div className="flex items-center gap-4">
      {column}
      <p
        aria-hidden="true"
        className={cn("min-w-0 break-words font-story text-heading text-narration", BAND_NAME)}
      >
        {name}
      </p>
    </div>
  ) : (
    <p
      aria-hidden="true"
      className={cn("break-words font-story text-heading text-narration", BAND_NAME)}
    >
      {name}
    </p>
  );
  // The band's roster spans its whole width, under the portrait and the name.
  return (
    <div
      key={character.id}
      data-presence=""
      className={cn(!inReply && "-mt-2", portrait ? "pb-4" : "pb-3", cast && "touch:pb-1")}
    >
      {inReply ? column : head}
      {cast && <CastPanel placement="band" />}
    </div>
  );
}

/**
 * The band's name gives way, as the header's title does, while a turn of the
 * character's names them in the story (Thread's NameShown), so a name never
 * shows twice; it keeps its room, so nothing below moves.
 */
const BAND_NAME =
  "transition-opacity duration-(--duration-quick) ease-fade [[data-name-shown]_&]:opacity-0";

/**
 * The floating portrait's rim: busy while a reply (or Write for me's
 * draft) is written, closing when that generation completes and fading when
 * it is stopped or fails; a still faint ring while
 * the owner writes in the composer.
 */
function ReplyRim() {
  const writing = useChat((state) => state.generating);
  const settled = useChat((state) => state.generationEnd === "complete");
  return <LamplightRim busy={writing} settled={settled} listen />;
}

/**
 * The phone header's small portrait: it fades in as the band's portrait
 * leaves view, driven by scrolling alone, in a slot that is always reserved
 * so the title never moves. Decorative: the title names the character.
 */
export function HeaderPortrait() {
  const character = useChatCharacter();
  if (character?.portrait == null) return null;
  return (
    <span
      aria-hidden="true"
      data-presence-header=""
      className="presence-in relative isolate shrink-0"
    >
      <Leaf id={character.id} name={character.name} version={character.portrait} className="w-8" />
    </span>
  );
}
