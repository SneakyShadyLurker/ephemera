import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** A sky engraved around the illustration. All linework uses the reader's palette. */
export function Frontispiece({ children, className }: { children: ReactNode; className: string }) {
  return (
    <div className={cn("relative isolate", className)}>
      <svg
        viewBox="0 0 480 380"
        fill="none"
        aria-hidden="true"
        focusable="false"
        className="pointer-events-none absolute inset-0 -z-(--z-raised) size-full text-dusk-line"
      >
        <g stroke="currentColor">
          <path opacity=".36" d="M66 248a181 181 0 1 1 348 0M73 246a174 174 0 1 1 334 0" />
          <path opacity=".5" strokeDasharray="1 6" d="M55 247a192 192 0 1 1 370 0" />
          <path opacity=".3" d="M46 286C-24 223 318 58 436 91C512 113 316 266 113 291" />
          <path
            opacity=".48"
            d="M42 156h31m-16-15v30m319-92 18-18m-35 5 9-14m42 45 12-6M94 84l11 9m2-26 8 10M401 266l14 7"
          />
          <circle cx="384" cy="170" r="15" opacity=".6" />
          <ellipse cx="384" cy="170" rx="28" ry="5" transform="rotate(-27 384 170)" opacity=".72" />
        </g>
        <g fill="currentColor">
          <path d="M112 103q2 15 13 16-11 1-13 16-2-15-13-16 11-1 13-16Zm205-54q1 10 9 11-8 1-9 11-1-10-9-11 8-1 9-11ZM64 213q1 11 9 12-8 1-9 12-1-11-9-12 8-1 9-12Zm370-7q2 16 13 17-11 1-13 17-2-16-13-17 11-1 13-17Z" />
          <circle cx="57" cy="156" r="3" />
          <circle cx="134" cy="67" r="2" />
          <circle cx="150" cy="105" r="1.5" />
          <circle cx="414" cy="134" r="2.5" />
          <circle cx="116" cy="196" r="2" />
          <circle cx="40" cy="244" r="2" />
          <circle cx="356" cy="106" r="1.5" />
        </g>
      </svg>
      <div className="pt-[5%]">{children}</div>
    </div>
  );
}
