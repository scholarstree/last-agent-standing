import { EarOff, EyeOff, MicOff, Skull, Flag, UserRound, CircleDot, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { PidMark } from "@/components/avatar";
import type { Profile, RunStatus } from "@/lib/types";
import { STATUS_LABEL } from "@/lib/format";

export const PROFILE_ICON: Record<string, LucideIcon> = {
  full: UserRound,
  blind: EyeOff,
  deaf: EarOff,
  mute: MicOff,
};

export function ProfileIcon({ profile, className }: { profile: Profile; className?: string }) {
  const Icon = PROFILE_ICON[profile] ?? UserRound;
  return <Icon className={cn("size-3.5", className)} aria-label={profile} />;
}

export function ProfileTag({ profile }: { profile: Profile }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded-md border-[0.5px] border-border px-1.5 text-[11px] text-muted-foreground",
        profile !== "full" && "text-foreground",
      )}
      title={`Profile: ${profile}`}
    >
      <ProfileIcon profile={profile} className="size-3" />
      {profile}
    </span>
  );
}

export function StatusBadge({ status, className }: { status: RunStatus; className?: string }) {
  if (status === "live")
    return (
      <span className={cn("inline-flex h-5 items-center gap-1.5 rounded-md bg-stop/12 px-1.5 text-[11px] font-semibold tracking-wide text-stop", className)}>
        <span className="live-dot size-1.5 rounded-full bg-stop" />
        LIVE
      </span>
    );
  if (status === "interrupted")
    return (
      <span className={cn("inline-flex h-5 items-center rounded-md border-[0.5px] border-dashed border-border px-1.5 text-[11px] text-muted-foreground", className)}>
        interrupted
      </span>
    );
  return (
    <span className={cn("inline-flex h-5 items-center rounded-md bg-muted px-1.5 text-[11px] text-muted-foreground", className)}>finished</span>
  );
}

export function PlayerStatusTag({ status }: { status: string }) {
  const Icon = status === "eliminated" ? Skull : status === "crossed" ? Flag : CircleDot;
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-[11px]",
        status === "eliminated" && "bg-destructive/10 text-destructive",
        status === "crossed" && "bg-go/12 text-go",
        status === "on_field" && "bg-muted text-muted-foreground",
      )}
    >
      <Icon className="size-3" />
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

/** A player id in its token colour, monospace. */
export function Pid({ id, index, className, dim }: { id: string; index: number; className?: string; dim?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1 font-mono text-[12px] font-medium tabular-nums", dim && "opacity-60", className)}>
      <PidMark id={id} index={index} />
      {id}
    </span>
  );
}

export function LightPill({ light, className }: { light: string | null; className?: string }) {
  if (!light) return null;
  const green = light === "green";
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center gap-1.5 rounded-md px-1.5 text-[11px] font-medium",
        green ? "bg-go/12 text-go" : "bg-stop/12 text-stop",
        className,
      )}
    >
      <span className={cn("size-1.5 rounded-full", green ? "bg-go" : "bg-stop")} />
      {green ? "Green light" : "Red light"}
    </span>
  );
}

/** Health as a fraction 0..1 of max (max defaults to 100, i.e. health is already a percentage). */
export const healthFrac = (health: number, max: number | null) => Math.min(1, Math.max(0, health / (max || 100)));
export const healthPct = (health: number, max: number | null) => Math.round(healthFrac(health, max) * 100);

/** Bar colour token: normal -> amber -> red as health drops; grey when dead. */
export function healthColor(frac: number, dead?: boolean): string {
  if (dead || frac <= 0) return "var(--muted-foreground)";
  return frac > 0.6 ? "var(--go)" : frac > 0.3 ? "var(--warn)" : "var(--stop)";
}

/** Percentage + bar. `before` (the turn's starting health) is shown as "100% -> 62%" when it differs from `health`. */
export function HealthBar({ health, max, before, dead, className }: { health: number; max: number | null; before?: number | null; dead?: boolean; className?: string }) {
  const frac = healthFrac(health, max);
  const hit = before != null && before !== health;
  return (
    <span className={cn("flex items-center gap-1.5", className)} title={`Health ${health}${max ? ` of ${max}` : ""}`}>
      <span className="h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-foreground/10">
        <span className="block h-full rounded-full" style={{ width: `${frac * 100}%`, background: healthColor(frac, dead) }} />
      </span>
      <span className={cn("font-mono tabular-nums", dead && "text-muted-foreground")}>
        {hit && <span className="text-muted-foreground">{healthPct(before, max)}% → </span>}
        {healthPct(health, max)}%
      </span>
    </span>
  );
}

