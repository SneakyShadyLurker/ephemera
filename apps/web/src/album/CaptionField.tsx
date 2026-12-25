import { ALBUM_LIMITS, type Picture, picturePatchSchema } from "@ephemera/core";
import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useId, useImperativeHandle, useState } from "react";
import { z } from "zod";
import { cn } from "@/lib/cn";
import { useAutosave } from "../sheet/autosave.ts";
import { FIELD_LABEL, PROSE_FIELD } from "../sheet/fields.ts";
import { InlineSave } from "../sheet/InlineSave.tsx";
import { ProseField } from "../sheet/ProseField.tsx";
import { captionSaved, refreshAlbum, saveCaption } from "./queries.ts";

/** What the viewer asks of the caption before it turns the page or closes: false keeps the edit in view. */
export interface CaptionHandle {
  settle: () => Promise<boolean>;
}

/** The autosave's fields; `name`, which it never saves empty, is constant here. */
const NAME = "Caption";
const schema = picturePatchSchema.extend({ name: z.literal(NAME) });
const LABELS = { name: "The caption", caption: "The caption" };

/**
 * The owner's words under a picture, edited where they are read. They save
 * as every field does; a save another tab overtook takes this one's words,
 * since a caption is one line with nothing in it to merge.
 */
export function CaptionField({
  characterId,
  picture,
  handle,
}: {
  characterId: string;
  picture: Picture;
  handle: RefObject<CaptionHandle | null>;
}) {
  const queryClient = useQueryClient();
  const fieldId = useId();
  const [caption, setCaption] = useState(picture.caption);
  const autosave = useAutosave<z.infer<typeof schema>, Picture>({
    id: picture.id,
    revision: picture.revision,
    fields: { name: NAME, caption },
    schema,
    labels: LABELS,
    wholeLabel: "The caption",
    save: async (id, patch, revision) => {
      const send = (at: number) => saveCaption(id, patch.caption ?? caption, at);
      let result = await send(revision);
      if (!result.ok && result.reason === "conflict") result = await send(result.revision);
      // Here, not in `onSaved`: a save the page turned away from still reaches the album.
      if (result.ok) await captionSaved(queryClient, characterId, result.saved);
      else if (result.reason === "gone") void refreshAlbum(queryClient, characterId);
      return result;
    },
    onSaved: () => {},
  });
  useImperativeHandle(handle, () => ({
    settle: async () => !autosave.hasUnsaved() || (await autosave.flush()),
  }));
  return (
    <div className="grid gap-1">
      <label htmlFor={fieldId} className={cn(FIELD_LABEL, "sr-only")}>
        Caption
      </label>
      <ProseField
        id={fieldId}
        rows={1}
        value={caption}
        maxLength={ALBUM_LIMITS.caption}
        placeholder="Write a caption"
        onChange={(event) => {
          setCaption(event.target.value.replace(/\s*\n\s*/g, " "));
          autosave.touch("caption");
        }}
        onBlur={() => void autosave.flush()}
        className={cn(PROSE_FIELD, "-mx-2 w-[calc(100%+1rem)] font-story text-ink text-turn")}
      />
      {autosave.status.kind !== "saved" && <InlineSave status={autosave.status} noun="picture" />}
    </div>
  );
}
