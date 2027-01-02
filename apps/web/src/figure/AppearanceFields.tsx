import { hexToLinearRgb, linearRgbToHex, type Rgb } from "@ephemera/core";
import { useState } from "react";
import { motionMs } from "@/app/motion-tokens.ts";
import { InfoIcon } from "@/components/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/cn";
import { COMPACT_FIELD } from "../sheet/fields.ts";
export function ColourStop({
  label,
  value,
  change,
}: {
  label: string;
  value: Rgb;
  change: (value: [number, number, number]) => void;
}) {
  const hex = linearRgbToHex(value);
  const [typing, setTyping] = useState<string>();
  const input = (next: string) => {
    const rgb = hexToLinearRgb(next);
    if (rgb) change(rgb);
  };
  return (
    <div className="flex min-w-0 items-center gap-1">
      <input
        type="color"
        aria-label={label}
        className="colour-swatch"
        value={hex}
        onChange={(event) => input(event.target.value)}
      />
      <label className="grid min-w-0 flex-1 text-meta text-reed">
        <span className="pl-1.5">{label}</span>
        <input
          aria-label={`${label}, hex`}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          value={typing ?? hex}
          aria-invalid={typing !== undefined && !hexToLinearRgb(typing)}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => {
            setTyping(event.target.value);
            input(event.target.value);
          }}
          onBlur={() => setTyping(undefined)}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          className={cn(
            COMPACT_FIELD,
            "min-w-0 border-transparent bg-transparent px-1.5 font-mono text-meta text-ink uppercase hover:border-rush focus:bg-canvas aria-invalid:border-ember",
          )}
        />
      </label>
    </div>
  );
}

export function Setting({
  label,
  value,
  min,
  max,
  unit,
  change,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  change: (n: number) => void;
}) {
  const [preview, show] = useState<number>();
  const number = preview ?? value;
  return (
    <div>
      <div className="flex items-center justify-between gap-2 text-note">
        <span>{label}</span>
        <span className="text-reed tabular-nums">
          {number}
          {unit}
        </span>
      </div>
      <Slider
        thumbLabel={label}
        min={min}
        max={max}
        step={1}
        value={number}
        centered={min === -max}
        onValueChange={(n) => show(n)}
        onValueCommitted={(n) => {
          show(undefined);
          if (n !== value) change(n);
        }}
      />
    </div>
  );
}

export function Percent({
  label,
  value,
  change,
}: {
  label: string;
  value: number;
  change: (n: number) => void;
}) {
  return (
    <Setting
      label={label}
      unit="%"
      min={0}
      max={100}
      value={Math.round(value * 100)}
      change={(n) => change(n / 100)}
    />
  );
}

export function Caption({
  label,
  tip,
  value,
  changed,
}: {
  label: string;
  tip: string;
  value?: string;
  changed?: boolean;
}) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={motionMs("--delay-tip")}
        closeDelay={motionMs("--delay-tip-close")}
        aria-label={`About ${label}`}
        className={cn(
          "flex min-h-6 min-w-0 flex-1 items-center gap-1 rounded-sm text-left text-note text-reed hover:text-ink data-popup-open:text-ink touch:min-h-11",
          changed && "font-medium text-dusk",
        )}
      >
        <span>{label}</span>
        <InfoIcon size={14} className="shrink-0" />
        {value && <span className="ml-auto shrink-0 font-medium tabular-nums">{value}</span>}
      </PopoverTrigger>
      <PopoverContent title={label} side="top" className="p-3 text-pretty text-ink text-note">
        {tip}
      </PopoverContent>
    </Popover>
  );
}

export function Choice<T extends string>({
  changed = false,
  label,
  tip,
  value,
  options,
  labels,
  change,
}: {
  label: string;
  tip?: string;
  value: T;
  options: readonly T[];
  labels?: Record<T, string>;
  changed?: boolean;
  change: (value: T) => void;
}) {
  return (
    <div className="grid min-w-0 gap-1">
      {tip ? (
        <Caption label={label} tip={tip} changed={changed} />
      ) : (
        <span className="text-meta text-reed">{label}</span>
      )}
      <Select<T>
        value={value}
        {...(labels ? { items: labels } : {})}
        onValueChange={(v) => {
          if (v !== null) change(v);
        }}
      >
        <SelectTrigger aria-label={label} placeholder={label} title={tip} />
        <SelectContent label={label}>
          {options.map((key) => (
            <SelectItem key={key} value={key}>
              {labels?.[key] ?? key}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
