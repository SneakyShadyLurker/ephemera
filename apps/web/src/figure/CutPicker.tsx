import { cutFor, HAIR_STYLES, type HairStyle } from "@ephemera/core";
import { useRef, useState } from "react";
import { Combobox, ComboboxItem, ComboboxPopup, ComboboxTrigger } from "@/components/ui/combobox";
import { strandLength } from "./LookSwatches.tsx";

type Cut = HairStyle | "From card" | "Custom";
const cuts = [...HAIR_STYLES].sort((a, b) => a.localeCompare(b, "en"));
const searchKeys = (name: Cut) => {
  if (name === "Custom" || name === "From card") return name;
  const { length, tie, locks } = cutFor(name);
  return [
    name,
    length < 0.14 ? "short" : length < 0.45 ? "medium" : "long",
    tie,
    locks ? "locks" : "",
  ].join(" ");
};

export function CutPicker({
  value,
  custom,
  original,
  change,
}: {
  value: Cut;
  custom: boolean;
  original: string;
  change: (cut: Cut) => void;
}) {
  const [query, search] = useState("");
  const results = useRef<HTMLDivElement>(null);
  const items: Cut[] = custom ? ["Custom", "From card", ...cuts] : ["From card", ...cuts];
  const terms = query.toLowerCase().trim().split(/\s+/);
  const shown = items.filter((name) =>
    terms.every((term) => searchKeys(name).toLowerCase().includes(term)),
  );
  const label = (name: Cut) => (name === "From card" ? `${original} · From card` : name);

  return (
    <Combobox<Cut>
      items={items}
      filteredItems={shown}
      autoHighlight
      value={value}
      itemToStringLabel={label}
      onValueChange={(next) => {
        if (next) change(next);
      }}
      inputValue={query}
      onInputValueChange={(text) => {
        search(text);
        results.current?.scrollTo({ top: 0 });
      }}
      onOpenChange={(open) => {
        if (open) search("");
      }}
    >
      <ComboboxTrigger aria-label="Hairstyle">{label(value)}</ComboboxTrigger>
      <ComboboxPopup
        label="Hairstyles"
        find={{ label: "Find a hairstyle", placeholder: "Search cuts, length or ties" }}
        results={results}
        status={
          !shown.length ? (
            <p className="p-3 text-reed">No styles found. Try “short” or “braid”.</p>
          ) : null
        }
      >
        {shown.map((name, index) => {
          const natural = name === "From card" || name === "Custom";
          const detail =
            name === "From card"
              ? original
              : name === "Custom"
                ? "Keep your adjustments"
                : undefined;
          const length = natural ? undefined : strandLength(cutFor(name).length);
          return (
            <ComboboxItem
              key={name}
              value={name}
              index={index}
              aside={length}
              detail={detail}
              describe={detail ?? length}
            >
              {name}
            </ComboboxItem>
          );
        })}
      </ComboboxPopup>
    </Combobox>
  );
}
