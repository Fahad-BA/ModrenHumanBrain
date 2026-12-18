// Small local stand-ins for the hosted shell components the app was
// first built with: a safe-area scrim and a one-screen layout (the part
// that can shrink goes in OneScreen.Fill, controls stay below it).

import type { CSSProperties, ReactNode } from "react";

export function SafeAreaTopScrim({ backgroundColor }: { backgroundColor: string }) {
  return (
    <div
      aria-hidden
      style={{ height: "env(safe-area-inset-top, 0px)", background: backgroundColor }}
    />
  );
}

export function OneScreen({
  children,
  className,
  maxWidth,
}: {
  children: ReactNode;
  className?: string;
  maxWidth?: string;
}) {
  const style: CSSProperties = maxWidth ? { maxWidth, marginInline: "auto" } : {};
  return (
    <div className={`flex h-dvh flex-col overflow-hidden ${className ?? ""}`} style={style}>
      {children}
    </div>
  );
}

OneScreen.Fill = function Fill({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`min-h-0 flex-1 ${className ?? ""}`}>{children}</div>;
};
