import Link from "next/link";
import { ScanSearch } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";

/** Sticky top bar: 48px, hairline border, blurred background. */
export function AppHeader({ children }: { children?: React.ReactNode }) {
  return (
    <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-3 border-b-[0.5px] border-border bg-background/95 px-3 backdrop-blur md:px-4">
      <Link href="/" className="flex shrink-0 items-center gap-2 text-sm font-medium tracking-tight">
        <BrandMark />
        <span className="max-sm:hidden">Last Agent Standing</span>
      </Link>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
      <Link
        href="/analysis"
        className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
        title="Player behaviour across episodes"
      >
        <ScanSearch className="size-3.5" />
        <span className="max-sm:hidden">Analysis</span>
      </Link>
      <ThemeToggle />
    </header>
  );
}

export function BrandMark() {
  return (
    <svg viewBox="0 0 32 32" className="size-6 shrink-0" aria-hidden>
      <rect width="32" height="32" rx="7" className="fill-foreground" />
      <rect x="6" y="7" width="20" height="2.5" rx="1.25" fill="var(--stop)" />
      <circle cx="16" cy="20" r="5" fill="var(--go)" />
    </svg>
  );
}
