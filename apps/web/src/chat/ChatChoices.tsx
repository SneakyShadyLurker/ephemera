import { useId } from "react";
import { PersonaSelect } from "../personas/PersonaSelect.tsx";
import { SamplerPresetSelect } from "./SessionPanel.tsx";

/**
 * Under the composer, the chat's persona and sampler preset as two quiet
 * choices at the start of one low line, each as wide as its words: each opens
 * the list Session offers and saves through the same setting, so a switch is
 * the choice and the option. Session keeps both, with their notes. The label
 * is in reed (a mark on phones), the value in ink; long values truncate
 * before the line wraps. On a short, wide page (a phone on its side) they lead
 * the message's own row instead, and the story keeps the height.
 */
export function ChatChoices() {
  const personaLabel = useId();
  const samplerLabel = useId();
  return (
    // One fixed row reserves both hit plates before their values arrive.
    // Short of room, neither takes more than half of the line from the other.
    <div className="chat-choices mx-2 grid min-w-0 shrink-0 grid-cols-[fit-content(50%)_minmax(0,1fr)] items-center gap-1 border-rush border-t py-0.5 short:order-first short:mx-0 short:border-t-0 short:border-e short:px-2">
      <div className="flex min-w-0">
        <PersonaSelect labelId={personaLabel} size="inline" />
      </div>
      <div className="flex min-w-0">
        <SamplerPresetSelect labelId={samplerLabel} />
      </div>
    </div>
  );
}
