"use client";

import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { cn } from "@/lib/utils";

type Theme = "system" | "light" | "dark";
const OPTIONS: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "System theme", icon: Monitor },
  { value: "light", label: "Light theme", icon: Sun },
  { value: "dark", label: "Dark theme", icon: Moon },
];

/** System / light / dark. Stored per device; the inline script in layout applies it before paint. */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => {
    try {
      const t = localStorage.getItem("las.theme") as Theme | null;
      if (t === "light" || t === "dark") setTheme(t);
    } catch {}
  }, []);

  function pick(t: Theme) {
    setTheme(t);
    try {
      if (t === "system") localStorage.removeItem("las.theme");
      else localStorage.setItem("las.theme", t);
    } catch {}
    (window as unknown as { __applyTheme?: () => void }).__applyTheme?.();
  }

  return (
    <div role="radiogroup" aria-label="Theme" className="flex h-7 items-center rounded-md border-[0.5px] border-border p-0.5">
      {OPTIONS.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={theme === value}
          aria-label={label}
          title={label}
          onClick={() => pick(value)}
          className={cn(
            "flex h-full w-6 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:text-foreground",
            theme === value && "bg-muted text-foreground",
          )}
        >
          <Icon className="size-3.5" />
        </button>
      ))}
    </div>
  );
}
