import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { type ReactNode, useId } from "react";
import { cn } from "@/lib/cn";
import { EXPLANATION } from "@/sheet/fields.ts";

const SWITCH_ROOT_BASE =
  "group/switch relative inline-flex shrink-0 items-center rounded-full border border-control-edge bg-surface-hover p-0.5 transition-[background-color,border-color] duration-(--duration-tint-quick) ease-fade after:absolute after:-inset-x-2 after:-inset-y-3 touch:after:inset-auto touch:after:top-1/2 touch:after:left-1/2 touch:after:size-11 touch:after:-translate-1/2 data-checked:border-ink data-checked:bg-ink data-disabled:cursor-default data-disabled:border-rush data-disabled:bg-rush";
const SWITCH_THUMB_BASE =
  "pointer-events-none block rounded-full bg-control-edge transition-[translate,background-color] duration-(--duration-arrive) ease-spring motion-reduce:transition-[background-color] motion-reduce:duration-(--duration-tint-arrive) data-checked:bg-canvas group-data-disabled/switch:bg-text-disabled";

const SWITCH_ROOT_DEFAULT = `${SWITCH_ROOT_BASE} h-5 w-9`;
const SWITCH_ROOT_SM = `${SWITCH_ROOT_BASE} h-4 w-7`;
const SWITCH_THUMB_DEFAULT = `${SWITCH_THUMB_BASE} size-3.5 data-checked:translate-x-4`;
const SWITCH_THUMB_SM = `${SWITCH_THUMB_BASE} size-2.5 data-checked:translate-x-3`;

/**
 * On or off. On is Ink, never Dusk (Dusk is the screen's one primary action);
 * the thumb travels on the spring. `sm` sits in dense rows such as prompt
 * blocks. The hit area reaches 44px on touch at either size.
 */
function Switch({
  className,
  size = "default",
  ...props
}: SwitchPrimitive.Root.Props & { size?: "default" | "sm" }) {
  const rootClass = size === "sm" ? SWITCH_ROOT_SM : SWITCH_ROOT_DEFAULT;
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={className === undefined ? rootClass : cn(rootClass, className)}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={size === "sm" ? SWITCH_THUMB_SM : SWITCH_THUMB_DEFAULT}
      />
    </SwitchPrimitive.Root>
  );
}

/**
 * A switch with its short label and help text beside it. The switch is named
 * by the label alone and described by the help, and a click anywhere on
 * either toggles it. `trailing` puts the switch on the row's trailing edge
 * (a settings row), where a click on the label toggles it; `about` (an
 * infotip) then follows the label, outside the `<label>`, so pressing it
 * never toggles the switch.
 */
function SwitchField({
  label,
  description,
  trailing = false,
  about,
  className,
  ...props
}: Omit<SwitchPrimitive.Root.Props, "aria-labelledby" | "aria-describedby" | "id" | "about"> & {
  label: ReactNode;
  description: ReactNode;
  trailing?: boolean;
  about?: ReactNode;
}) {
  const labelId = useId();
  const descriptionId = useId();
  const inputId = useId();
  if (trailing) {
    return (
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-6">
        <div className="grid gap-0.5">
          <span className="block">
            <label id={labelId} htmlFor={inputId} className="font-medium text-ink text-ui">
              {label}
            </label>
            {about}
          </span>
          <span id={descriptionId} className={EXPLANATION}>
            {description}
          </span>
        </div>
        <Switch
          id={inputId}
          aria-labelledby={labelId}
          aria-describedby={descriptionId}
          className={cn("mt-0.5", className)}
          {...props}
        />
      </div>
    );
  }
  return (
    <label className="flex items-start gap-3">
      <Switch
        aria-labelledby={labelId}
        aria-describedby={descriptionId}
        className={cn("mt-0.5", className)}
        {...props}
      />
      <span className="grid gap-0.5">
        <span id={labelId} className="font-medium text-ink text-ui">
          {label}
        </span>
        <span id={descriptionId} className={EXPLANATION}>
          {description}
        </span>
      </span>
    </label>
  );
}

export { SWITCH_ROOT_SM, SWITCH_THUMB_SM, Switch, SwitchField };
