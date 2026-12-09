import { ART_FAMILIES, type ArtFamily } from "@ephemera/core";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { oneOf } from "@/lib/one-of.ts";
import { FAMILY_NAMES } from "../settings/pictures.ts";

const isArtFamily = oneOf(ART_FAMILIES);

/** Shared ComfyUI art-family picker used by workflow import and inline editing. */
export function FamilySelect({
  value,
  onChange,
  disabled,
  defaultOpen,
  onOpenChangeComplete,
  triggerClassName,
  labelId,
  label,
}: {
  value: ArtFamily;
  onChange: (family: ArtFamily) => void;
  disabled?: boolean;
  defaultOpen?: boolean;
  onOpenChangeComplete?: (open: boolean) => void;
  triggerClassName?: string;
} & ({ labelId: string; label?: never } | { label: string; labelId?: never })) {
  return (
    <Select
      defaultOpen={defaultOpen}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null && isArtFamily(next)) onChange(next);
      }}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <SelectTrigger
        {...(labelId === undefined ? { "aria-label": label } : { "aria-labelledby": labelId })}
        placeholder="Family"
        className={triggerClassName}
      >
        {FAMILY_NAMES[value]}
      </SelectTrigger>
      <SelectContent label="Families">
        {ART_FAMILIES.map((family) => (
          <SelectItem key={family} value={family}>
            {FAMILY_NAMES[family]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
