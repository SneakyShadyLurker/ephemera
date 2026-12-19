import { MarkIcon, SettingsIcon } from "@/components/icons";
import {
  Drawer,
  DrawerCloseIcon,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { WindowLink } from "../settings/window-link.tsx";
import { Destinations } from "./Navigation.tsx";
import { ThemeSwitch } from "./ThemeSwitch.tsx";
import { setNavOpen, useUi } from "./ui.ts";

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
