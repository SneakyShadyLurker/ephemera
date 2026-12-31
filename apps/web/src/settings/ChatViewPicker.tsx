import type { ChatView } from "@ephemera/core";
import { useId } from "react";
import { Radio, RadioGroup } from "@/components/ui/radio-group";
import { useSetting, useUpdateSettings } from "./settings.ts";

const VIEWS: readonly { value: ChatView; name: string; about: string }[] = [
  { value: "portrait", name: "Portrait", about: "The card’s picture beside the latest reply." },
  {
    value: "both",
    name: "Portrait and figure",
    about: "The picture in the story, the 3D figure beside it.",
  },
  { value: "figure", name: "Figure", about: "The 3D figure alone, in the portrait’s place." },
];

/** Where each miniature puts its parts, in a chat 176 wide: the portrait, the figure, the prose. */
const SCENE: Record<ChatView, { leaf?: number; person?: number; prose: [at: number, w: number] }> =
  {
    portrait: { leaf: 26, prose: [72, 78] },
    both: { leaf: 14, person: 146, prose: [54, 62] },
    figure: { person: 42, prose: [82, 78] },
  };

/**
 * Settings > Appearance > Character in chat, named by the row's label: three
 * miniatures of the chat, each tile one label. The chosen one has its lamp lit.
 */
export function ChatViewPicker({ labelId, hintId }: { labelId: string; hintId: string }) {
  const view = useSetting((settings) => settings.chatView);
  const updateSettings = useUpdateSettings();
  return (
    <RadioGroup
      aria-labelledby={labelId}
      aria-describedby={hintId}
      value={view}
      onValueChange={(chatView: ChatView) => updateSettings({ chatView })}
      className="grid-cols-1 gap-3 @min-[30rem]:grid-cols-3"
    >
      {VIEWS.map(({ value, name, about }) => (
        <label
          key={value}
          className="chat-view-tile press grid cursor-pointer grid-cols-[7.5rem_minmax(0,1fr)] content-start items-center gap-x-3 gap-y-2 rounded-xl border border-rush bg-surface p-1.5 hover:bg-surface-hover has-data-checked:border-dusk-line has-data-checked:shadow-[0_0_0_1px_var(--dusk-line)] @min-[30rem]:grid-cols-1 @min-[30rem]:pb-2.5"
        >
          <Miniature view={value} />
          <span className="grid gap-1 px-1">
            <span className="flex items-center gap-2 text-ink text-ui">
              <Radio value={value} />
              {name}
            </span>
            <span className="text-note text-reed">{about}</span>
          </span>
        </label>
      ))}
    </RadioGroup>
  );
}

function Miniature({ view }: { view: ChatView }) {
  const pool = useId();
  const { leaf, person, prose } = SCENE[view];
  const [at, width] = prose;
  return (
    <svg
      viewBox="0 0 176 104"
      aria-hidden="true"
      focusable="false"
      className="w-full rounded-lg border border-rush bg-canvas"
    >
      {person !== undefined && (
        <g transform={`translate(${person} 56)`}>
          <radialGradient id={pool}>
            <stop offset="35%" stopColor="var(--dusk)" stopOpacity="0.36" />
            <stop offset="100%" stopColor="var(--dusk)" stopOpacity="0" />
          </radialGradient>
          <ellipse data-part="pool" cy="2" rx="28" ry="50" fill={`url(#${pool})`} />
          <ellipse cy="37" rx="14" ry="2.6" className="fill-none stroke-dusk-line" opacity="0.7" />
          <g data-part="person" className="fill-ink">
            <circle cy="-26.5" r="4.6" />
            <path d="M-2-22h4l.4 2.2c4 .6 6.2 1.6 6.8 4.4l2.3 14.6c.3 1.8-2 2.3-2.5.6L6.3-9.5 5.4-2.5c1.2 4 1.2 8 .6 12.5L4 36H.9L0 12-.9 36H-4L-6 10c-.6-4.5-.6-8.5.6-12.5l-.9-7L-9 .2c-.5 1.7-2.8 1.2-2.5-.6l2.3-14.6c.6-2.8 2.8-3.8 6.8-4.4Z" />
          </g>
        </g>
      )}
      {leaf !== undefined && (
        <g data-part="leaf" transform={`translate(${leaf} 35)`}>
          <rect
            width="30"
            height="45"
            rx="3"
            strokeWidth="1.2"
            className="fill-surface-selected stroke-dusk-line"
          />
          <circle cx="15" cy="16.5" r="5" className="fill-dusk" />
          <path d="M5.5 42.5q0-17 9.5-17t9.5 17Z" className="fill-dusk" />
        </g>
      )}
      <g data-part="prose" fill="none" strokeWidth="2" strokeLinecap="round">
        {[1, 0.92, 0.97, 0.6].map((share, line) => (
          <path
            key={share}
            d={`M${at} ${37 + line * 8}h${width * share}`}
            pathLength="1"
            className="stroke-reed"
          />
        ))}
        {[0.8, 0.5].map((share, line) => (
          <path
            key={share}
            d={`M${at} ${73 + line * 8}h${width * share}`}
            pathLength="1"
            className="stroke-ink"
          />
        ))}
      </g>
      <path d="M0 18h176" className="stroke-rush" />
    </svg>
  );
}
