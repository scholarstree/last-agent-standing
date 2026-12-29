"use client";

import { createContext, useContext } from "react";
import type { AvatarCrop } from "@/lib/avatars";
import { playerColor } from "@/lib/board";
import { makerColor } from "@/lib/makers";
import { cn } from "@/lib/utils";

/** The episode's makers in order (company runs), for MakerTag colours; empty otherwise. */
export const MakersContext = createContext<string[]>([]);

/** Avatar crops for the current episode; empty outside an episode page or while the sheets load. */
export const AvatarContext = createContext<Record<string, AvatarCrop>>({});

/**
 * A player's face from their sprite sheet, framed in their token colour. Falls back to the plain colour (with the id
 * when `label` is set) when there is no sheet.
 */
export function Avatar({
  id,
  index,
  size = 24,
  dim,
  className,
  title,
}: {
  id: string;
  index: number;
  size?: number;
  dim?: boolean;
  className?: string;
  title?: string;
}) {
  const crop = useContext(AvatarContext)[id];
  const color = playerColor(index);
  const k = crop ? size / crop.size : 1;
  return (
    <span
      title={title}
      className={cn("relative inline-block shrink-0 overflow-hidden rounded-[22%] bg-muted", dim && "opacity-50 grayscale", className)}
      style={{ width: size, height: size }}
    >
      {crop ? (
        <span
          aria-hidden
          className="absolute inset-0"
          style={{
            backgroundImage: `url(${crop.url})`,
            backgroundSize: `${crop.sheetW * k}px ${crop.sheetH * k}px`,
            backgroundPosition: `${-crop.x * k}px ${-crop.y * k}px`,
            backgroundRepeat: "no-repeat",
            imageRendering: "pixelated",
          }}
        />
      ) : (
        <span aria-hidden className="absolute inset-0" style={{ background: color }} />
      )}
      {/* the colour ring sits on top of the face */}
      <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[22%]" style={{ boxShadow: `inset 0 0 0 ${size >= 24 ? 2 : 1.5}px ${color}` }} />
    </span>
  );
}

/** The small marker in front of a player id: a face when the episode has one, else the colour dot. */
export function PidMark({ id, index }: { id: string; index: number }) {
  const has = Boolean(useContext(AvatarContext)[id]);
  if (!has) return <span className="size-2 shrink-0 rounded-full" style={{ background: playerColor(index) }} />;
  return <Avatar id={id} index={index} size={16} />;
}

/** A model's maker in its company colour (company runs, decisions 135). Nothing when there is no maker. */
export function MakerTag({ maker, className, short, dot }: { maker: string | null | undefined; className?: string; short?: boolean; dot?: boolean }) {
  const makers = useContext(MakersContext);
  if (!maker) return null;
  const color = makerColor(Math.max(0, makers.indexOf(maker)));
  if (dot) return <span title={`Made by ${maker}`} className={cn("size-2 shrink-0 rounded-full", className)} style={{ background: color }} />;
  return (
    <span
      title={`Made by ${maker}`}
      className={cn("inline-flex h-5 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium whitespace-nowrap", className)}
      style={{ background: `color-mix(in oklab, ${color} 15%, transparent)`, color: `color-mix(in oklab, ${color} 65%, var(--foreground))` }}
    >
      <span className="size-1.5 shrink-0 rounded-full" style={{ background: color }} />
      {short ? maker.split(/\s+/)[0] : maker}
    </span>
  );
}

/** "Claude Opus · Anthropic", and the model that really played when it differs from the role (a rehearsal). */
export function ModelLine({ info, className }: { info: { model: string; maker: string | null; playsAs: string | null }; className?: string }) {
  if (!info.maker && !info.playsAs) return <span className={cn("font-mono text-[11px] text-muted-foreground", className)}>{info.model}</span>;
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground", className)}>
      <MakerTag maker={info.maker} />
      <span className="font-mono" title="The model that played">
        {info.model}
      </span>
    </span>
  );
}
