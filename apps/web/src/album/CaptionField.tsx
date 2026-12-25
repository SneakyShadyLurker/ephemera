import { ALBUM_LIMITS, collapseLines, type Picture, picturePatchSchema } from "@ephemera/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type RefObject, useId, useImperativeHandle, useState } from "react";
import { z } from "zod";
import { cn } from "@/lib/cn";
import { useAutosave } from "../sheet/autosave.ts";
import { ConflictNotice, useReload } from "../sheet/ConflictNotice.tsx";
import { FIELD_LABEL, PROSE_FIELD } from "../sheet/fields.ts";
import { InlineSave } from "../sheet/InlineSave.tsx";
import { ProseField } from "../sheet/ProseField.tsx";
import { useLeaveGuard } from "../sheet/SheetFrame.tsx";
import { albumQuery, captionSaved, refreshAlbum, saveCaption } from "./queries.ts";

/** What the viewer asks of the caption before it turns the page or closes. */
export interface CaptionHandle {
  /** The words as they stand in the field. */
  words: string;
  /** Saves what is not saved yet; false when that failed. */
  settle: () => Promise<boolean>;
}

/** The autosave's fields; `name`, which it never saves empty, is constant here. */
const NAME = "Caption";
const schema = picturePatchSchema.extend({ name: z.literal(NAME) });
const LABELS = { name: "The caption", caption: "The caption" };

interface CaptionProps {
  characterId: string;
  picture: Picture;
  handle: RefObject<CaptionHandle | null>;
}

/** The owner's words under a picture, edited where they are read and saved as every field is. */
export function CaptionField({ characterId, picture, handle }: CaptionProps) {
  const album = useQuery({ ...albumQuery(characterId), refetchOnMount: false });
  const [round, reload] = useReload(() => album.refetch());
  return (
    <CaptionEditor
      key={round}
      characterId={characterId}
      // As the reload left it: the page around it follows a moment later.
      picture={album.data?.pictures.find(({ id }) => id === picture.id) ?? picture}
      handle={handle}
      onReload={reload}
    />
  );
}

function CaptionEditor({
  characterId,
  picture,
  handle,
  onReload,
}: CaptionProps & { onReload: () => Promise<void> }) {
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
      const result = await saveCaption(id, patch.caption ?? caption, revision);
      // Here, not in `onSaved`: a save the page turned away from still reaches the album.
      if (result.ok) await captionSaved(queryClient, characterId, result.saved);
      else if (result.reason === "gone") void refreshAlbum(queryClient, characterId);
      return result;
    },
    onSaved: () => {},
  });
  useImperativeHandle(handle, () => ({
    words: caption,
    settle: async () => !autosave.hasUnsaved() || (await autosave.flush()),
  }));
  const leaveGuard = useLeaveGuard(autosave, () => {}, false, "picture");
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
          setCaption(collapseLines(event.target.value));
          autosave.touch("caption");
        }}
        onBlur={() => void autosave.flush()}
        className={cn(PROSE_FIELD, "-mx-2 w-[calc(100%+1rem)] font-story text-ink text-turn")}
      />
      {autosave.status.kind !== "saved" && <InlineSave status={autosave.status} noun="picture" />}
      {autosave.status.kind === "conflict" && (
        <ConflictNotice
          noun="picture"
          placement="inline"
          onReload={onReload}
          onKeepMine={() => void autosave.keepMine()}
        />
      )}
      {leaveGuard}
    </div>
  );
}
