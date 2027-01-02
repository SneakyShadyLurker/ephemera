import {
  ACCESSORY_LIMITS,
  type Accessories,
  type Accessory,
  type AccessorySlot,
  accessory,
  accessorySlots,
  ornaments,
  paired,
  wearing,
} from "@ephemera/core";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Choice, ColourStop, Setting } from "./AppearanceFields.tsx";

export function accessorySummary(base?: Accessories, value?: Accessories | null) {
  const count = Object.keys(wearing(base, value)).length;
  return count ? count + (count === 1 ? " piece" : " pieces") : "None";
}

export function AccessoryControls({
  base,
  value,
  change,
}: {
  base?: Accessories | undefined;
  value: Accessories | null;
  change: (next: Accessories | null) => void;
}) {
  const active = wearing(base, value);
  const [slot, select] = useState<AccessorySlot>(
    () => accessorySlots.find((s) => active[s]) ?? "Glasses",
  );
  const piece = active[slot];
  const other = paired(slot);
  const update = (key: AccessorySlot, replacement?: Accessory | null) => {
    const next = { ...value };
    if (replacement === undefined) delete next[key];
    else next[key] = replacement;
    change(Object.keys(next).length ? next : null);
  };
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {accessorySlots.map(
          (s) =>
            active[s] && (
              <Button
                key={s}
                size="text"
                variant="quiet"
                aria-pressed={s === slot}
                onClick={() => select(s)}
              >
                {s} · {active[s].kind}
              </Button>
            ),
        )}
        {value && (
          <Button size="text" variant="quiet" className="ml-auto" onClick={() => change(null)}>
            Reset all accessories
          </Button>
        )}
      </div>
      <div className="grid min-w-0 grid-cols-2 gap-2">
        <Choice label="Placement" value={slot} options={accessorySlots} change={select} />
        <Choice<Accessory["kind"] | "None">
          label="Accessory"
          value={piece?.kind ?? "None"}
          options={["None", ...ornaments[slot]]}
          change={(kind) => update(slot, kind === "None" ? null : accessory(kind))}
        />
      </div>
      {piece && (
        <>
          <div className="grid min-w-0 grid-cols-2 items-center gap-3">
            <ColourStop
              label="Accessory colour"
              value={piece.colour}
              change={(colour) => update(slot, { ...piece, colour })}
            />
            <Setting
              label="Size"
              {...ACCESSORY_LIMITS.size}
              unit="%"
              value={Math.round(piece.size * 100)}
              change={(size) => update(slot, { ...piece, size: size / 100 })}
            />
          </div>
          <Setting
            label={slot === "Headband" ? "Forward" : "Position"}
            min={-ACCESSORY_LIMITS.offset}
            max={ACCESSORY_LIMITS.offset}
            unit=" mm"
            value={piece.offset}
            change={(offset) => update(slot, { ...piece, offset })}
          />
        </>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        {other && piece && (
          <Button size="text" variant="quiet" onClick={() => update(other, piece)}>
            Copy to {other.toLowerCase()}
          </Button>
        )}
        {value?.[slot] !== undefined && (
          <Button size="text" variant="quiet" onClick={() => update(slot)}>
            Reset {slot.toLowerCase()}
          </Button>
        )}
      </div>
    </div>
  );
}
