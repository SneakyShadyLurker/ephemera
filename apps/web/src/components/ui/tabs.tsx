import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cn } from "@/lib/cn";

/*
 * Vertical tabs drawn as an index: a hairline rule with the names beside it,
 * quiet until active or hovered, and an accent bar on the rule that glides
 * to the active name (the character sheet's index grammar). A panel that
 * opens arrives from the side it was chosen from (`panel-arrive`); the one
 * it replaces hides at once.
 */

const Tabs = TabsPrimitive.Root;

/** The index: its names, and the bar that marks the active one. */
function TabsList({ className, children, ...props }: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List className={cn("relative grid border-rush border-l", className)} {...props}>
      {children}
      <TabsPrimitive.Indicator className="absolute top-0 -left-px h-(--active-tab-height) w-0.5 translate-y-(--active-tab-top) bg-dusk-line transition-[translate,height] duration-(--duration-panel-in) ease-spring motion-reduce:transition-none" />
    </TabsPrimitive.List>
  );
}

function TabsTab({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      className={cn(
        "press flex min-h-10 items-center gap-2 rounded-r-md px-2.5 text-left text-note text-reed hover:bg-surface-hover hover:text-ink data-active:bg-surface-selected data-active:font-medium data-active:text-ink touch:min-h-11 desktop:gap-3 desktop:px-4",
        className,
      )}
      {...props}
    />
  );
}

function TabsPanel({ className, ...props }: TabsPrimitive.Panel.Props) {
  return <TabsPrimitive.Panel className={cn("panel-arrive", className)} {...props} />;
}

export { Tabs, TabsList, TabsPanel, TabsTab };
