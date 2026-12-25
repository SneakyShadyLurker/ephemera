import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { InlineStatus } from "@/app/NoticeCard.tsx";
import { SwitchField } from "@/components/ui/switch";
import { notReached } from "../signin/signin.ts";
import { setAlbumOn } from "./queries.ts";

/** Turns the album on or off and says when that did not reach the server. */
export function useAlbumSwitch(characterId: string) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const turn = async (enabled: boolean) => {
    setBusy(true);
    setFailed(false);
    setFailed(!(await setAlbumOn(queryClient, characterId, enabled)));
    setBusy(false);
  };
  return { turn, busy, failed };
}

/** The album's one switch, on the sheet and at the end of the album: on for every character until turned off. */
export function AlbumSwitch({ id, name, on }: { id: string; name: string; on: boolean }) {
  const { turn, busy, failed } = useAlbumSwitch(id);
  return (
    <div className="grid gap-2">
      <SwitchField
        label="Keep pictures"
        description={
          on
            ? `On: pictures from chats with ${name} stay here when the chat ends.`
            : "Off: new pictures leave with their chat. The ones here stay."
        }
        checked={on}
        disabled={busy}
        onCheckedChange={(enabled) => void turn(enabled)}
      />
      {failed && <NotTurned on={on} />}
    </div>
  );
}

export function NotTurned({ on }: { on: boolean }) {
  return (
    <InlineStatus tone="error" as="p" role="alert">
      The album is still {on ? "on" : "off"}: {notReached()}.
    </InlineStatus>
  );
}
