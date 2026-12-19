import { Link, useMatchRoute } from "@tanstack/react-router";
import { GLIDE } from "@/app/glide.ts";
import {
  CharactersIcon,
  ChatIcon,
  LorebookIcon,
  MarkIcon,
  PersonaIcon,
  PresetsIcon,
  SettingsIcon,
} from "@/components/icons";
import {
  Drawer,
  DrawerCloseIcon,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { cn } from "@/lib/cn";
import { WindowLink } from "../settings/window-link.tsx";
import { useInFlight } from "./Screen.tsx";
import { ThemeSwitch } from "./ThemeSwitch.tsx";
import { setNavOpen, useUi } from "./ui.ts";

const DESTINATIONS = [
  { to: "/", label: "Chat", Icon: ChatIcon },
  { to: "/characters", label: "Characters", Icon: CharactersIcon },
  { to: "/personas", label: "Personas", Icon: PersonaIcon },
  { to: "/lorebooks", label: "Lorebooks", Icon: LorebookIcon },
  { to: "/presets", label: "Presets", Icon: PresetsIcon },
  { to: "/settings", label: "Settings", Icon: SettingsIcon },
] as const;

/**
 * The active row's marker, in the palette's accent line: it says "you are
 * here", over a ground only a step off the rail's. One exists at a time, so
 * its transition name makes it glide between rows.
 */
function Marker() {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "absolute top-1/2 left-0 h-5 w-[3px] -translate-y-1/2 rounded-full bg-dusk-line [view-transition-name:nav-marker]",
        GLIDE,
      )}
    />
  );
}

function Destinations({
  layout,
  onNavigate,
}: {
  layout: "rail" | "icons" | "sheet";
  onNavigate?: () => void;
}) {
  // The memory screen the chat's Memory mark opened is the chat's: Chat is marked, not Characters.
  const fromChat =
    useMatchRoute()({ to: "/characters/$id/memory", search: { from: "chat" } }) !== false;
  return (
    <ul className="grid gap-1">
      {DESTINATIONS.map(({ to, label, Icon }) => (
        <li
          key={to}
          className={cn(
            (to === "/characters" || to === "/settings") &&
              (layout === "sheet"
                ? "mt-1 border-rush border-t pt-2"
                : "mt-2 border-rush border-t pt-3"),
          )}
        >
          <Link
            to={to}
            // Characters matches its own screen exactly then, so the memory screen is not its.
            activeOptions={{ exact: fromChat && to === "/characters" }}
            {...(fromChat && to === "/"
              ? ({ "data-status": "active", "aria-current": "page" } as const)
              : {})}
            onClick={onNavigate}
            className={cn(
              "press group relative flex items-center rounded-lg font-medium text-reed hover:bg-surface-hover hover:text-ink data-[status=active]:bg-surface-selected data-[status=active]:text-ink data-[status=active]:hover:bg-surface-hover",
              layout === "rail" && "h-11 gap-3.5 px-4 text-ui",
              layout === "sheet" && "h-13 gap-4 px-4 text-lead",
              layout === "icons" && "h-14 flex-col justify-center gap-1 text-tag leading-none",
            )}
          >
            {({ isActive }) => (
              <>
                {isActive && <Marker />}
                <Icon
                  size={layout === "sheet" ? 24 : 20}
                  className="group-data-[status=active]:text-dusk-line"
                />
                {label}
              </>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * Desktop: a single-line signature above the library. Tablet: icons over persistent labels.
 */
export function Rail({ compact }: { compact: boolean }) {
  const writing = useInFlight();
  return (
    <nav
      aria-label="Main"
      className={cn(
        "flex h-dvh shrink-0 flex-col overflow-y-auto border-rush border-r bg-surface pt-[env(safe-area-inset-top)] pb-[calc(1.25rem+env(safe-area-inset-bottom))]",
        compact ? "w-20 items-stretch px-1.5" : "w-rail px-3",
      )}
    >
      <div
        className={cn(
          "text-ink",
          compact
            ? "flex h-14 shrink-0 items-center justify-center"
            : "flex items-center gap-2 px-2 pt-6",
        )}
      >
        <span className="grid shrink-0">
          <MarkIcon
            dripping
            writing={writing}
            size={compact ? 32 : 44}
            aria-label={compact ? "Ephemera" : undefined}
          />
        </span>
        {!compact && (
          <span className="font-display text-wordmark tracking-[0.025em]">Ephemera</span>
        )}
      </div>
      <div className={compact ? "mt-3" : "mt-9"}>
        <Destinations layout={compact ? "icons" : "rail"} />
      </div>
      <div className="mt-auto flex justify-center pt-6">
        <ThemeSwitch orientation={compact ? "vertical" : "horizontal"} />
      </div>
    </nav>
  );
}

/**
 * Phone: navigation is a bottom sheet, the same overlay grammar as Session:
 * its header the lockup as title, then the close control.
 */
export function NavSheet() {
  const open = useUi((state) => state.navOpen);
  return (
    <Drawer open={open} onOpenChange={setNavOpen} showSwipeHandle>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle className="flex items-center gap-2 pl-2 font-normal">
            <MarkIcon size={20} />
            <span className="font-display text-wordmark tracking-[0.04em]">Ephemera</span>
          </DrawerTitle>
          <DrawerCloseIcon label="Close navigation" />
        </DrawerHeader>
        <nav
          aria-label="Main"
          className="min-h-0 overflow-y-auto px-3 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))]"
        >
          <Destinations layout="sheet" onNavigate={() => setNavOpen(false)} />
          <div className="mt-3 grid gap-2 border-rush border-t px-4 pt-3">
            <ThemeSwitch labelled />
            <WindowLink
              model={null}
              section="appearance"
              onClick={() => setNavOpen(false)}
              className="row flex min-h-11 items-center gap-3 rounded-md px-3 text-ink text-ui"
            >
              <SettingsIcon size={20} />
              Appearance
            </WindowLink>
          </div>
        </nav>
      </DrawerContent>
    </Drawer>
  );
}
