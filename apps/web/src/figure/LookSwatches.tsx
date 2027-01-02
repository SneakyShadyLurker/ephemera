import {
  dyeStops,
  type FigureEyes,
  type FigureHair,
  type Iris,
  linearRgbToHex,
  type Rgb,
} from "@ephemera/core";
import { useId } from "react";
import { cn } from "@/lib/cn";

export type HairPigment = Pick<FigureHair, "root" | "tip" | "dye">;

export function cutName(hair: FigureHair) {
  if (hair.length === 0) return "Shaved";
  if (hair.style) return hair.style;
  if (hair.locks) return "Locs";
  const ties = {
    ponytail: "Ponytail",
    bun: "Bun",
    braid: "Braid",
    braids: "Twin braids",
    twintails: "Pigtails",
  };
  if (hair.tie !== "loose") return ties[hair.tie];
  if (hair.length < 0.02) return "Close crop";
  if (hair.length < 0.14) return "Short cut";
  return hair.curl >= 0.8
    ? "Coils"
    : hair.curl >= 0.42
      ? "Curls"
      : hair.curl >= 0.18
        ? "Waves"
        : "Straight";
}

export const strandLength = (length: number) =>
  length > 0 && length < 0.1
    ? `${Math.round(length * 1000)} mm`
    : `${Number((length * 100).toFixed(1))} cm`;

/** A miniature lock. Full-length regional dye still shows both pigments. */
const sections: Partial<Record<NonNullable<HairPigment["dye"]>["pattern"], string>> = {
  Split: "M20 0H40V40H24Q14 21 20 0",
  Highlights:
    "M3 0H8Q2 20 14 40H10Q-1 20 3 0M18 0H23Q17 20 28 40H24Q13 20 18 0M32 0H35Q32 20 40 40H37Q28 20 32 0",
  Lowlights: "M7 0H13Q9 20 20 40H12Q3 20 7 0M28 0H33Q29 20 38 40H31Q21 20 28 0",
  Fringe: "M0 0H40V13Q19 27 0 16Z",
  Underlayer: "M0 27Q25 23 40 15V40H0Z",
};
export function HairSwatch({
  hair,
  natural,
  className,
}: {
  hair: HairPigment;
  natural?: Rgb | undefined;
  className?: string;
}) {
  const id = useId();
  const [start, end] = dyeStops(hair.dye);
  const section = hair.dye && sections[hair.dye.pattern];
  const root = linearRgbToHex(hair.root);
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 40 40"
      className={cn(
        "size-8 shrink-0 overflow-hidden rounded-[26%] ring-1 ring-control-edge/70",
        className,
      )}
    >
      <defs>
        <linearGradient id={id} x1="0" x2="0.3" y1="0" y2="1">
          <stop offset={Math.max(0, start)} stopColor={root} />
          <stop offset={Math.min(1, end)} stopColor={linearRgbToHex(hair.tip)} />
        </linearGradient>
        <linearGradient id={`${id}s`} x1="0" y1="0" x2=".28" y2="1">
          <stop offset="10%" stopOpacity=".17" />
          <stop offset="30%" stopColor="white" stopOpacity=".04" />
          <stop offset="40%" stopColor="white" stopOpacity=".28" />
          <stop offset="56%" stopColor="white" stopOpacity="0" />
          <stop offset="80%" stopOpacity=".09" />
          <stop offset="100%" stopOpacity="0" />
        </linearGradient>
      </defs>
      {section && <rect width="40" height="40" fill={root} />}
      <path d={section ?? "M0 0H40V40H0Z"} fill={`url(#${id})`} />
      {natural && hair.dye?.regrowth ? (
        <rect width="40" height={40 * hair.dye.regrowth} fill={linearRgbToHex(natural)} />
      ) : null}
      <path
        d="M-5-3C-4 18 19 15 12 44M3-3C2 15 28 13 19 44M15-3C11 9 37 15 31 44M27-3C20 9 50 12 41 44"
        fill="none"
        stroke="#000"
        strokeOpacity=".2"
        strokeWidth="3"
      />
      <path
        d="M0-3C0 18 25 15 16 44M8-3C6 15 30 12 24 44M18-3C15 9 44 17 34 44M21-3C20 9 46 12 36 44"
        fill="none"
        stroke="#fff"
        strokeOpacity=".28"
        strokeWidth=".8"
      />
      <rect width="40" height="40" fill={`url(#${id}s)`} />
    </svg>
  );
}

export function IrisSwatch({ iris, className }: { iris: Iris; className?: string }) {
  const inner = linearRgbToHex(iris.inner);
  const outer = linearRgbToHex(iris.outer);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-8 shrink-0 rounded-full ring-1 ring-control-edge",
        className,
      )}
      style={{
        background: `
      radial-gradient(circle at 34% 29%, #fff 0 5%, #fffa 6%, transparent 10%),
      radial-gradient(circle closest-side, #090a10 31%, #0b0d17ac 34%, transparent 42%, transparent 80%, #080913a8 97%),
      repeating-conic-gradient(#ffffff29 0deg, #0002 3deg, transparent 4deg 8deg),
      radial-gradient(circle closest-side, ${inner} 42%, ${outer} 83%)`,
      }}
    />
  );
}

/** Face-on order. The subject's right appears at the viewer's left. */
export function EyeSwatch({ eyes }: { eyes: FigureEyes }) {
  if (!eyes.right) return <IrisSwatch iris={eyes} />;
  return (
    <span className="flex items-center -space-x-1.5">
      <IrisSwatch iris={eyes.right} className="size-5" />
      <IrisSwatch iris={eyes} className="size-5" />
    </span>
  );
}
