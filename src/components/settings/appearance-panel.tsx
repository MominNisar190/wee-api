"use client";

import { Check, Sun, Moon, Monitor } from "lucide-react";
import { useTheme } from "@/hooks/use-theme";
import { THEMES, type ThemeId, type ColorMode } from "@/lib/themes";
import { cn } from "@/lib/utils";

export function AppearancePanel() {
  const { theme, mode, setTheme, setMode } = useTheme();

  return (
    <div className="space-y-8 mt-4">

      {/* Dark / Light Mode */}
      <section className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-foreground">Display mode</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Choose between dark and light mode. Saved to this device.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 max-w-md">
          <ModeCard
            label="Dark"
            icon={Moon}
            value="dark"
            isActive={mode === "dark"}
            onPick={() => setMode("dark")}
            preview={
              <div className="h-12 rounded-lg overflow-hidden flex">
                <div className="w-1/3 bg-[oklch(0.08_0.02_258)]" />
                <div className="flex-1 bg-[oklch(0.10_0.02_258)]" />
              </div>
            }
          />
          <ModeCard
            label="Light"
            icon={Sun}
            value="light"
            isActive={mode === "light"}
            onPick={() => setMode("light")}
            preview={
              <div className="h-12 rounded-lg overflow-hidden flex">
                <div className="w-1/3 bg-[oklch(0.95_0.008_258)]" />
                <div className="flex-1 bg-[oklch(0.97_0.005_258)]" />
              </div>
            }
          />
        </div>
      </section>

      {/* Color Theme */}
      <section className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-foreground">Accent color</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Pick the accent color used across the app. Works in both dark and light mode.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {THEMES.map((t) => (
            <ThemeCard
              key={t.id}
              id={t.id}
              name={t.name}
              tagline={t.tagline}
              swatch={t.swatch}
              isActive={t.id === theme}
              onPick={() => setTheme(t.id)}
            />
          ))}
        </div>
      </section>
    </div>
  );
}

function ModeCard({
  label,
  icon: Icon,
  value,
  isActive,
  onPick,
  preview,
}: {
  label: string;
  icon: typeof Moon;
  value: ColorMode;
  isActive: boolean;
  onPick: () => void;
  preview: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={isActive}
      aria-label={`Use ${label} mode`}
      className={cn(
        "flex flex-col gap-3 rounded-xl border p-4 text-left transition-all",
        isActive
          ? "border-primary/60 ring-2 ring-primary/30 bg-primary/5"
          : "border-border hover:border-primary/30 hover:bg-accent/50",
      )}
    >
      {preview}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Icon className="h-4 w-4 text-muted-foreground" />
          <span className="text-sm font-medium text-foreground">{label}</span>
        </div>
        {isActive && (
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">
            <Check className="h-3 w-3" />
            On
          </span>
        )}
      </div>
    </button>
  );
}

function ThemeCard({
  id,
  name,
  tagline,
  swatch,
  isActive,
  onPick,
}: {
  id: ThemeId;
  name: string;
  tagline: string;
  swatch: string;
  isActive: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={isActive}
      aria-label={`Use ${name} theme`}
      className={cn(
        "flex flex-col gap-3 rounded-xl border p-4 text-left transition-all",
        isActive
          ? "border-primary/60 ring-2 ring-primary/30 bg-primary/5"
          : "border-border hover:border-primary/30 hover:bg-accent/50",
      )}
    >
      <div className="flex items-center justify-between">
        <span
          aria-hidden
          className="h-9 w-9 shrink-0 rounded-xl"
          style={{ background: swatch, boxShadow: "inset 0 0 0 1px oklch(1 0 0 / 0.15)" }}
        />
        {isActive && (
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">
            <Check className="h-3 w-3" />
            Active
          </span>
        )}
      </div>
      <div>
        <div className="text-sm font-semibold text-foreground">{name}</div>
        <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{tagline}</div>
      </div>
      <div className="flex h-1.5 overflow-hidden rounded-full gap-0.5" aria-hidden>
        <span className="flex-1 rounded-full" style={{ background: swatch }} />
        <span className="w-4 rounded-full bg-border" />
        <span className="w-4 rounded-full bg-muted" />
      </div>
      <span className="sr-only">Theme id: {id}</span>
    </button>
  );
}
