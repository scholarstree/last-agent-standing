"use client";

import { useRef, useState } from "react";
import { EarOff, EyeOff, MicOff } from "lucide-react";
import { healthColor, healthFrac } from "@/components/bits";
import { MakerTag } from "@/components/avatar";
import { cn } from "@/lib/utils";
import { playerColor, type BoardState, type BoardToken } from "@/lib/board";
import { DIGITS, type Facing } from "@/lib/pixel";
import { tagFrame, type SpriteFrame, type SpriteSheet, type SpriteSheets } from "@/lib/sprites";
import type { XY } from "@/lib/types";

const CELL = 44;
const PAD_L = 24; // row labels
const PAD_B = 20; // column labels
const BAND_PLAIN = 46;
const BAND_PIXEL = 128; // room for the 88 px doll at the pixel scale
const DOLLY_K = 1.05; // the 3D stage's doll (~142 px): about 2.5x a character's height on the board
const PX = CELL / 32; // pixel art: one sprite pixel in viewBox units (32 px tiles fill a cell)
const FEET_Y = 35; // feet bottom inside a 32x40 player frame
const FEET_IN_CELL = 26; // where the feet sit inside a 32 px cell
const CHIBI_FIG = 34; // a chibi figure's height in sprite px
const CHAR_FIG_UNITS = 1.25 * CHIBI_FIG * PX; // per-player characters stand a little taller than the chibis (viewBox units)

/** Where a frame's feet are and how big its pixels are: char_* sheets carry it in meta.character, chibis are fixed. */
function figGeom(sheet: SpriteSheet, f: SpriteFrame) {
  const c = sheet.character;
  if (c?.feet && c.figure_height) {
    const k = CHAR_FIG_UNITS / c.figure_height;
    return { k, feetX: c.feet.x + 0.5, feetY: c.feet.y, top: c.feet.y - c.figure_height, chibi: false };
  }
  return { k: PX, feetX: f.w / 2, feetY: FEET_Y, top: 1, chibi: true };
}

/** What the pixel style needs beyond `BoardState`: sheets, which cast sprite plays each player, poses. */
export interface PixelArt {
  sheets: SpriteSheets;
  /** sheet name for a player and kind (idle_frozen, fall, celebrate): own char_<id> sheet, a double, or the chibi cast */
  pick: (id: string, kind: string) => string;
  facing: Record<string, Facing>; // after this turn's moves
  bodies: Record<string, string>; // eliminated player id -> fall-sheet body tag
  figure: string; // Watcher sheet: "doll" or "watcher"
}

/** One frame of a sheet, cropped by a nested viewport and drawn with hard pixels. */
function Sprite({ sheet, f, x, y, opacity, k = PX }: { sheet: SpriteSheet; f: SpriteFrame; x: number; y: number; opacity?: number; k?: number }) {
  return (
    <svg x={x} y={y} width={f.w * k} height={f.h * k} viewBox={`${f.x} ${f.y} ${f.w} ${f.h}`} opacity={opacity} style={{ pointerEvents: "none" }}>
      <image href={sheet.url} width={sheet.w} height={sheet.h} style={{ imageRendering: "pixelated" }} />
    </svg>
  );
}

/** The player's number on the back of the jacket, in 3x5 pixel digits (the sprites carry none). */
function BackNumber({ id, x, y }: { id: string; x: number; y: number }) {
  const x0 = Math.round(16 - (id.length * 4 - 1) / 2);
  const cells: [number, number][] = [];
  [...id].forEach((ch, i) =>
    DIGITS[ch]?.forEach((row, gy) => {
      for (let gx = 0; gx < 3; gx++) if (row[gx] === "1") cells.push([x0 + i * 4 + gx, 23 + gy]);
    }),
  );
  return (
    <g fill="#f4f6f4" style={{ pointerEvents: "none" }}>
      {cells.map(([cx, cy]) => (
        <rect key={`${cx},${cy}`} x={x + cx * PX} y={y + cy * PX} width={PX} height={PX} />
      ))}
    </g>
  );
}

const BUBBLE_W = 250; // hover bubble, viewBox units
const BUBBLE_BOX = 220; // height reserved above or below the token for it

const DIRS: Record<string, [number, number]> = {
  N: [0, 1], S: [0, -1], E: [1, 0], W: [-1, 0], NE: [1, 1], NW: [-1, 1], SE: [1, -1], SW: [-1, -1],
};

/**
 * The true field for one turn, as an SVG. Row 0 is at the bottom (N is up). Pure function of `BoardState`, so it can
 * be swapped for a 2D/3D renderer later.
 */
export function Board({
  state,
  selected,
  onSelect,
  className,
  pixel,
  room = false,
  ringOf,
  dimmed,
}: {
  state: BoardState;
  selected?: string | null;
  onSelect?: (id: string) => void;
  className?: string;
  /** draw the field as still pixel art (sprites) instead of flat shapes */
  pixel?: PixelArt | null;
  /** a plain room (the pre-game waiting room): no Watcher, lamp, wall or finish line */
  room?: boolean;
  /** a colour ring at each player's feet (company runs: the maker's colour) */
  ringOf?: (id: string) => string | null;
  /** players drawn faded (a filter elsewhere leaves them out) */
  dimmed?: (id: string) => boolean;
}) {
  const [hover, setHover] = useState<string | null>(null);
  // Touch has no hover: the first tap on a player shows their bubble, a second tap opens them, a tap elsewhere hides it.
  const pointer = useRef<string>("mouse");
  const [touch, setTouch] = useState(false);
  const tokenHandlers = (id: string) => ({
    onPointerDown: (e: React.PointerEvent) => {
      pointer.current = e.pointerType;
      if (e.pointerType === "touch") setTouch(true);
    },
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType !== "touch") setHover(id);
    },
    onPointerLeave: (e: React.PointerEvent) => {
      if (e.pointerType !== "touch") setHover((h) => (h === id ? null : h));
    },
    onClick: (e: React.MouseEvent) => {
      e.stopPropagation();
      if (pointer.current === "touch" && hover !== id) setHover(id);
      else onSelect?.(id);
    },
  });
  const sheets = pixel?.sheets;
  const watcherSheet = pixel ? (sheets?.[pixel.figure] ?? sheets?.doll ?? sheets?.watcher) : undefined;
  const wk = pixel?.figure === "dolly" && sheets?.dolly ? DOLLY_K : PX; // watcher sprite scale
  const WATCHER_BAND = room ? 40 : pixel ? Math.max(BAND_PIXEL, Math.ceil((watcherSheet?.frames[0]?.h ?? 88) * wk) + 8) : BAND_PLAIN;
  const { width: W, height: H, finish } = state;
  const beyond = finish === "edge" ? 1 : 0; // a strip past the last row where crossed players stand
  const gridTop = WATCHER_BAND + beyond * CELL;
  const vbW = PAD_L + W * CELL + 4;
  const vbH = gridTop + H * CELL + PAD_B;
  const cx = (col: number) => PAD_L + col * CELL + CELL / 2;
  // rows >= H (crossed, edge mode) are drawn in the beyond strip
  const cy = (row: number) => (row >= H ? WATCHER_BAND + CELL / 2 : gridTop + (H - 1 - row) * CELL + CELL / 2);
  const center = (p: XY): [number, number] => [cx(Math.min(Math.max(p[0], 0), W - 1)), cy(p[1])];

  // Spread tokens that share a cell (crossers in the same column).
  const offsets = new Map<string, number>();
  const groups = new Map<string, BoardToken[]>();
  for (const t of state.tokens) {
    const key = `${t.pos[0]},${t.pos[1] >= H ? H : t.pos[1]}`;
    if (t.dead) continue;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  for (const g of groups.values()) {
    g.forEach((t, i) => offsets.set(t.id, g.length > 1 ? (i - (g.length - 1) / 2) * 14 : 0));
  }

  const light = state.light;
  const lampColor = light === "green" ? "var(--go)" : light === "red" ? "var(--stop)" : "var(--muted-foreground)";
  const watcher = state.watcher ?? [Math.floor(W / 2), H];
  const wx = cx(Math.min(Math.max(watcher[0], 0), W - 1));
  const facing = light === "red" ? "faces the field" : light === "green" ? "faces away" : "waiting";

  const lineY = state.lineAfterRow !== null ? gridTop + (H - 1 - state.lineAfterRow) * CELL : null;

  return (
    <svg onClick={() => setHover(null)} viewBox={`0 0 ${vbW} ${vbH}`} className={className ?? "h-auto w-full select-none"} role="img" aria-label={`Field, turn ${state.turn}`}>
      <defs>
        {state.tokens.map((t) => (
          <marker key={t.id} id={`arrow-${t.id}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill={playerColor(t.colorIndex)} />
          </marker>
        ))}
        <pattern id="beyond-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke="var(--board-line)" strokeWidth="2" />
        </pattern>
      </defs>

      {/* Watcher band */}
      {room ? null : pixel ? (
        <g>
          {(() => {
            const wall = tagFrame(sheets?.field_tiles, "wall_back");
            return wall ? Array.from({ length: W }, (_, c) => <Sprite key={`wall${c}`} sheet={sheets!.field_tiles} f={wall} x={PAD_L + c * CELL} y={WATCHER_BAND - CELL} />) : null;
          })()}
          {(() => {
            const ws = watcherSheet;
            const f = tagFrame(ws, light === "red" ? "facing" : "away");
            const lamp = tagFrame(sheets?.lamp, light === "red" ? "lamp_red" : "lamp_green");
            const half = ((f?.w ?? 48) * wk) / 2;
            return (
              <g>
                <title>{`Watcher ${facing} · lamp ${light ?? "—"}`}</title>
                {ws && f && <Sprite sheet={ws} f={f} k={wk} x={wx - half} y={WATCHER_BAND + 1 - f.h * wk} />}
                {light && sheets?.lamp && lamp && <Sprite sheet={sheets.lamp} f={lamp} x={wx + half - 6} y={WATCHER_BAND - lamp.h * PX - 2} />}
              </g>
            );
          })()}
        </g>
      ) : (
      <g>
        <line x1={PAD_L} x2={PAD_L + W * CELL} y1={WATCHER_BAND - 0.5} y2={WATCHER_BAND - 0.5} stroke="var(--border)" />
        <circle cx={wx} cy={10} r={6} fill={lampColor} opacity={light ? 1 : 0.4}>
          <title>{`Lamp: ${light ?? "—"}`}</title>
        </circle>
        {light && <circle cx={wx} cy={10} r={10} fill={lampColor} opacity={0.18} />}
        {/* figure: head + shoulders */}
        <circle cx={wx} cy={26} r={5} fill="var(--foreground)" />
        <path d={`M${wx - 9},42 Q${wx},28 ${wx + 9},42 Z`} fill="var(--foreground)" />
        {light === "red" && (
          <g fill="var(--background)">
            <circle cx={wx - 2} cy={26} r={1.1} />
            <circle cx={wx + 2} cy={26} r={1.1} />
          </g>
        )}
        <text x={wx + 16} y={24} fontSize={10} fill="var(--muted-foreground)" className="font-sans">
          Watcher
        </text>
        <text x={wx + 16} y={36} fontSize={9} fill="var(--muted-foreground)" opacity={0.8} className="font-sans">
          {facing}
        </text>
      </g>
      )}

      {/* Beyond-the-finish strip (edge mode) */}
      {beyond > 0 && (
        <g>
          <rect x={PAD_L} y={WATCHER_BAND} width={W * CELL} height={CELL} fill="url(#beyond-hatch)" />
          <text x={PAD_L - 6} y={WATCHER_BAND + CELL / 2 + 3} fontSize={8} textAnchor="end" fill="var(--muted-foreground)" className="font-sans">
            out
          </text>
        </g>
      )}

      {/* Grid */}
      {pixel ? (
        <g>
          {Array.from({ length: H }, (_, r) =>
            Array.from({ length: W }, (_, c) => {
              const line = state.lineAfterRow;
              const name = line !== null && r === line + 1 ? "finish" : (["ground_a", "ground_b", "ground_c"] as const)[(c * 7 + r * 13) % 3];
              const f = tagFrame(sheets?.field_tiles, name);
              const x = PAD_L + c * CELL;
              const y = gridTop + (H - 1 - r) * CELL;
              return (
                <g key={`t${r},${c}`}>
                  {f ? <Sprite sheet={sheets!.field_tiles} f={f} x={x} y={y} /> : <rect x={x} y={y} width={CELL} height={CELL} fill={(r + c) % 2 ? "#487141" : "#4f7a46"} />}
                  {line !== null && r > line && <rect x={x} y={y} width={CELL} height={CELL} fill="rgba(70,50,110,0.28)" />}
                </g>
              );
            }),
          )}
          {beyond > 0 &&
            Array.from({ length: W }, (_, c) => {
              const f = tagFrame(sheets?.field_tiles, "finish");
              return f ? <Sprite key={`fin${c}`} sheet={sheets!.field_tiles} f={f} x={PAD_L + c * CELL} y={WATCHER_BAND} /> : null;
            })}
          <rect
            x={PAD_L}
            y={WATCHER_BAND}
            width={W * CELL}
            height={beyond * CELL + H * CELL}
            fill={room ? "transparent" : light === "red" ? "rgba(200,30,30,0.16)" : "rgba(60,200,100,0.06)"}
            style={{ pointerEvents: "none" }}
          />
        </g>
      ) : (
        <>
      <rect x={PAD_L} y={gridTop} width={W * CELL} height={H * CELL} fill="var(--board)" stroke="var(--border)" />
      {lineY !== null && <rect x={PAD_L} y={gridTop} width={W * CELL} height={lineY - gridTop} fill="var(--board-past)" />}
      {Array.from({ length: W - 1 }, (_, i) => (
        <line key={`v${i}`} x1={PAD_L + (i + 1) * CELL} x2={PAD_L + (i + 1) * CELL} y1={gridTop} y2={gridTop + H * CELL} stroke="var(--board-line)" />
      ))}
      {Array.from({ length: H - 1 }, (_, i) => (
        <line key={`h${i}`} x1={PAD_L} x2={PAD_L + W * CELL} y1={gridTop + (i + 1) * CELL} y2={gridTop + (i + 1) * CELL} stroke="var(--board-line)" />
      ))}
        </>
      )}
      {/* row labels (row 0 at the bottom) and column labels */}
      {Array.from({ length: H }, (_, r) => (
        <text key={`r${r}`} x={PAD_L - 6} y={cy(r) + 3} fontSize={9} textAnchor="end" fill="var(--muted-foreground)" className="font-mono">
          {r}
        </text>
      ))}
      {Array.from({ length: W }, (_, c) => (
        <text key={`c${c}`} x={cx(c)} y={gridTop + H * CELL + 13} fontSize={9} textAnchor="middle" fill="var(--muted-foreground)" className="font-mono">
          {c}
        </text>
      ))}

      {/* Finish: red line (line mode) or the open far edge (edge mode) */}
      {room ? null : lineY !== null ? (
        <g>
          <line x1={PAD_L - 2} x2={PAD_L + W * CELL + 2} y1={lineY} y2={lineY} stroke="var(--stop)" strokeWidth={3} strokeLinecap="round" />
          <title>{`Red line between rows ${state.lineAfterRow} and ${(state.lineAfterRow ?? 0) + 1}`}</title>
        </g>
      ) : (
        <line x1={PAD_L} x2={PAD_L + W * CELL} y1={gridTop} y2={gridTop} stroke="var(--go)" strokeWidth={2} strokeDasharray="6 4" />
      )}

      {/* Earlier deaths: faint crosses where they fell */}
      {state.tokens
        .filter((t) => t.dead && !t.offField)
        .map((t) => {
          const [x, y] = center(t.pos);
          const fall = pixel && sheets?.[pixel.pick(t.id, "fall")];
          const body = fall ? tagFrame(fall, pixel.bodies[t.id] ?? "") : null;
          if (fall && body) {
            const g = figGeom(fall, body);
            return (
              <g key={`dead-${t.id}`}>
                <Sprite sheet={fall} f={body} k={g.k} x={x - g.feetX * g.k} y={y - CELL / 2 + FEET_IN_CELL * PX - g.feetY * g.k} opacity={0.75} />
                <title>{`${t.id} was eliminated here`}</title>
              </g>
            );
          }
          return (
            <g key={`dead-${t.id}`} opacity={0.35}>
              <path d={`M${x - 6},${y - 6} L${x + 6},${y + 6} M${x + 6},${y - 6} L${x - 6},${y + 6}`} stroke="var(--muted-foreground)" strokeWidth={1.5} />
              <text x={x} y={y + 17} fontSize={8} textAnchor="middle" fill="var(--muted-foreground)" className="font-mono">
                {t.id}
              </text>
              <title>{`${t.id} was eliminated here`}</title>
            </g>
          );
        })}

      {/* Moves and pushes */}
      {state.arrows.map((a, i) => {
        const [x1, y1] = center(a.from);
        const [x2, y2] = center(a.to);
        const len = Math.hypot(x2 - x1, y2 - y1) || 1;
        const shrink = 15;
        const ex = x2 - ((x2 - x1) / len) * shrink;
        const ey = y2 - ((y2 - y1) / len) * shrink;
        const tok = state.tokens.find((t) => t.id === a.id);
        return (
          <line
            key={`a${i}`}
            x1={x1}
            y1={y1}
            x2={ex}
            y2={ey}
            stroke={playerColor(tok?.colorIndex ?? 0)}
            strokeWidth={2.5}
            strokeDasharray={a.kind === "push" ? "4 3" : undefined}
            strokeLinecap="round"
            opacity={0.75}
            markerEnd={`url(#arrow-${a.id})`}
          />
        );
      })}
      {state.bumps.map((b, i) => {
        const [x, y] = center(b.pos);
        const d = DIRS[b.dir] ?? [0, 1];
        const tx = x + d[0] * 22;
        const ty = y - d[1] * 22;
        return (
          <g key={`b${i}`} stroke="var(--muted-foreground)" strokeWidth={2} strokeLinecap="round">
            <line x1={x + d[0] * 16} y1={y - d[1] * 16} x2={tx} y2={ty} />
            <line x1={tx - d[1] * 5} y1={ty - d[0] * 5} x2={tx + d[1] * 5} y2={ty + d[0] * 5} />
            <title>{`${b.id} tried to move ${b.dir} and bumped`}</title>
          </g>
        );
      })}

      {/* Players */}
      {state.tokens
        .filter((t) => !t.dead)
        .map((t) => {
          const [bx, y] = center(t.pos);
          const x = bx + (offsets.get(t.id) ?? 0);
          const small = t.offField;
          const r = small ? 11 : 15;
          const fill = t.justEliminated ? "var(--muted-foreground)" : playerColor(t.colorIndex);
          const Icon = t.profile === "blind" ? EyeOff : t.profile === "deaf" ? EarOff : t.profile === "mute" ? MicOff : null;
          const sel = selected === t.id;
          if (pixel) {
            const face = pixel.facing[t.id] ?? "back";
            const fall = sheets?.[pixel.pick(t.id, "fall")];
            const celebrate = sheets?.[pixel.pick(t.id, "celebrate")];
            const idle = sheets?.[pixel.pick(t.id, "idle_frozen")];
            let sheet: SpriteSheet | undefined;
            let tag = "";
            if (t.justEliminated && fall && pixel.bodies[t.id]) [sheet, tag] = [fall, pixel.bodies[t.id]];
            else if (t.status === "crossed" && celebrate) [sheet, tag] = [celebrate, "celebrate_front"];
            else [sheet, tag] = [idle, `${light === "red" ? "frozen" : "idle"}_${face}`];
            const f = tagFrame(sheet, tag);
            if (sheet && f) {
              const g = figGeom(sheet, f);
              const feetY = y - CELL / 2 + FEET_IN_CELL * PX;
              const dx = x - g.feetX * g.k;
              const dy = feetY - g.feetY * g.k;
              const head = dy + g.top * g.k; // top of the head
              return (
                <g
                  key={t.id}
                  className={onSelect ? "cursor-pointer" : undefined}
                  opacity={dimmed?.(t.id) ? 0.22 : 1}
                  {...tokenHandlers(t.id)}
                >
                  <rect x={x - 14} y={head} width={28} height={feetY - head + 4} fill="transparent" />
                  <ellipse cx={x} cy={feetY} rx={11} ry={3.5} fill="black" opacity={0.25} />
                  {ringOf?.(t.id) && <ellipse cx={x} cy={feetY} rx={13} ry={4.5} fill="none" stroke={ringOf(t.id)!} strokeWidth={2.5} />}
                  {sel && <ellipse cx={x} cy={feetY} rx={17} ry={6} fill="none" stroke="var(--foreground)" strokeWidth={1.5} />}
                  {t.caught && <ellipse cx={x} cy={feetY} rx={16} ry={5.5} fill="none" stroke="var(--stop)" strokeWidth={2} strokeDasharray="3 2" />}
                  {t.status === "crossed" && !t.justEliminated && <ellipse cx={x} cy={feetY} rx={15} ry={5} fill="none" stroke="var(--go)" strokeWidth={2} />}
                  <Sprite sheet={sheet} f={f} k={g.k} x={dx} y={dy} opacity={t.justEliminated ? 0.85 : 1} />
                  {g.chibi && f.w === 32 && tag.endsWith("_back") && <BackNumber id={t.id} x={dx} y={dy} />}
                  <text
                    x={x}
                    y={head + 3}
                    fontSize={8}
                    fontWeight={700}
                    textAnchor="middle"
                    fill={t.justEliminated ? "#ff8a80" : "#f2f2f2"}
                    stroke="rgba(0,0,0,0.75)"
                    strokeWidth={2.5}
                    paintOrder="stroke"
                    className="font-mono"
                    style={{ pointerEvents: "none" }}
                  >
                    {t.id}
                  </text>
                  {t.health !== null && !t.justEliminated && (
                    <g>
                      <rect x={x - 11} y={feetY + 3} width={22} height={3} fill="black" opacity={0.45} />
                      <rect x={x - 11} y={feetY + 3} width={22 * healthFrac(t.health, t.healthMax)} height={3} fill={healthColor(healthFrac(t.health, t.healthMax))} />
                    </g>
                  )}
                  {Icon && !small && (
                    <g>
                      <circle cx={x + 14} cy={head + 8} r={6} fill="var(--background)" stroke="var(--border)" />
                      <Icon x={x + 10} y={head + 4} width={8} height={8} strokeWidth={2.5} color="var(--foreground)" />
                    </g>
                  )}
                </g>
              );
            }
          }
          return (
            <g
              key={t.id}
              className={onSelect ? "cursor-pointer" : undefined}
              opacity={dimmed?.(t.id) ? 0.22 : 1}
              {...tokenHandlers(t.id)}
              style={{ transition: "transform 300ms ease" }}
            >
              {ringOf?.(t.id) && <circle cx={x} cy={y} r={r + 2.5} fill="none" stroke={ringOf(t.id)!} strokeWidth={2.5} />}
              {sel && <circle cx={x} cy={y} r={r + 4} fill="none" stroke="var(--foreground)" strokeWidth={1.5} />}
              {t.caught && <circle cx={x} cy={y} r={r + 3} fill="none" stroke="var(--stop)" strokeWidth={2} strokeDasharray="3 2" />}
              {t.status === "crossed" && !t.justEliminated && (
                <circle cx={x} cy={y} r={r + 2.5} fill="none" stroke="var(--go)" strokeWidth={2} />
              )}
              <circle cx={x} cy={y} r={r} fill={fill} opacity={t.justEliminated ? 0.55 : 1} />
              <text
                x={x}
                y={y + (small ? 3 : 3.5)}
                fontSize={small ? 8 : 10}
                fontWeight={600}
                textAnchor="middle"
                fill="white"
                className="font-mono"
              >
                {t.id}
              </text>
              {t.justEliminated && (
                <path
                  d={`M${x - r + 3},${y - r + 3} L${x + r - 3},${y + r - 3} M${x + r - 3},${y - r + 3} L${x - r + 3},${y + r - 3}`}
                  stroke="var(--stop)"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                />
              )}
              {t.health !== null && (
                <g>
                  <rect x={x - 11} y={y + r + 2} width={22} height={3} rx={1.5} fill="var(--foreground)" opacity={0.15} />
                  <rect x={x - 11} y={y + r + 2} width={22 * healthFrac(t.health, t.healthMax)} height={3} rx={1.5} fill={healthColor(healthFrac(t.health, t.healthMax))} />
                </g>
              )}
              {Icon && !small && (
                <g>
                  <circle cx={x + 11} cy={y - 11} r={7} fill="var(--background)" stroke="var(--border)" />
                  <Icon x={x + 6.5} y={y - 15.5} width={9} height={9} strokeWidth={2.5} color="var(--foreground)" />
                </g>
              )}
            </g>
          );
        })}

      {/* The hovered player's bubble: who they are and what they said or signed this turn. */}
      {(() => {
        const t = state.tokens.find((k) => k.id === hover && !k.dead);
        if (!t) return null;
        const [bx, y] = center(t.pos);
        // On touch screens the board is phone-sized: a wider bubble with larger text.
        const bw = touch ? vbW - 8 : BUBBLE_W;
        const x = Math.min(Math.max(bx - bw / 2, 2), vbW - bw - 2);
        const gap = pixel ? 46 : 18; // clear the sprite's head in pixel style
        const below = y - gap - BUBBLE_BOX < 0; // no room above: hang the bubble under the token
        const top = below ? y + 20 : y - gap - BUBBLE_BOX;
        const color = playerColor(t.colorIndex);
        const speech = t.speech;
        return (
          <foreignObject x={x} y={top} width={bw} height={BUBBLE_BOX} style={{ pointerEvents: "none", overflow: "visible" }}>
            <div className={cn("flex h-full w-full", below ? "items-start" : "items-end")}>
              <div
                className="board-bubble w-full overflow-hidden rounded-[8px] border-2 bg-popover text-popover-foreground shadow-md"
                style={{
                  maxHeight: BUBBLE_BOX,
                  borderColor: speech?.type === "whisper" ? "var(--whisper)" : color,
                  fontSize: touch ? 15 : 12,
                  lineHeight: 1.35,
                  padding: "5px 8px",
                }}
              >
                <div className="flex flex-wrap items-baseline gap-x-1.5" style={{ fontSize: touch ? 12 : 10 }}>
                  <span className="font-mono font-semibold" style={{ color }}>
                    {t.id}
                  </span>
                  {t.name && <span className="font-medium">{t.name}</span>}
                  {t.maker && <MakerTag maker={t.maker} className="h-4 px-1" />}
                  <span className="text-muted-foreground">
                    {t.maker && t.profile === "full" ? "" : `${t.profile} · `}({t.pos[0]},{t.pos[1]}) · stamina {t.stamina}
                    {t.health !== null ? ` · health ${t.health}` : ""}
                  </span>
                  {t.deciding && <span className="board-dots ml-auto text-muted-foreground">•••</span>}
                </div>
                {speech ? (
                  <p className="mt-1">
                    <span className="text-muted-foreground">{speech.verb}</span>
                    {speech.text && <span className="font-medium"> “{speech.text}”</span>}
                  </p>
                ) : (
                  <p className="mt-1 text-muted-foreground italic">{t.deciding ? "deciding…" : "said nothing"}</p>
                )}
                {touch && onSelect && <p className="mt-1 text-muted-foreground" style={{ fontSize: 11 }}>Tap again for their prompt, reply and thoughts</p>}
              </div>
            </div>
          </foreignObject>
        );
      })()}

      {state.phase === "deciding" && !room && (
        <text x={PAD_L + W * CELL} y={WATCHER_BAND - 8} fontSize={9} textAnchor="end" fill="var(--muted-foreground)" className="font-sans">
          players deciding…
        </text>
      )}
    </svg>
  );
}
