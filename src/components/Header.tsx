import React from 'react';

interface HeaderProps {
  isOffline?: boolean;
}

export const Header: React.FC<HeaderProps> = ({ isOffline = false }) => {
  return (
    <header
      className="border-b border-[#F4EDE1]/15 bg-[#0E1512]/95 backdrop-blur sticky top-0 z-40"
      // Safe-area (Case 001 fix, Dec 4, 2026): in the installed PWA the
      // status bar is translucent and this sticky header slides under
      // it — Ivy's screenshots show the brand row half-hidden behind
      // the clock/notch. The inset pushes the header clear of it.
      style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3.5">
        {/* Brand & System Identity — small header (2026-11-12 first-screen simplification). */}
        <div className="flex items-center gap-3.5">
          <a
            href="https://rrr-landing.onrender.com"
            aria-label="RealReentryRegister home"
            className="w-11 h-11 rounded-xl border border-[#C99A44]/40 flex items-center justify-center shrink-0 shadow-md overflow-hidden bg-[#0E1512]"
          >
            <img
              src="/icon.svg"
              alt="RealReentryRegister emblem"
              className="w-full h-full object-cover"
              onError={(e) => {
                (e.currentTarget as HTMLElement).style.display = 'none';
              }}
            />
          </a>
          <div className="flex-1 py-0.5 min-w-0">
            <div className="relative flex items-center gap-2">
              {/* Exactly one single gold line behind the header text. */}
              <span
                aria-hidden="true"
                className="absolute left-0 right-0 top-1/2 -translate-y-1/2 h-px bg-[#C99A44]/35 pointer-events-none"
              />
              <h1 className="relative inline-block bg-[#0E1512] pr-2 text-base sm:text-lg font-bold tracking-tight text-[#F4EDE1] font-serif leading-tight">
                RealReentryRegister
              </h1>
              {isOffline && (
                <span className="relative inline-flex items-center px-2 py-0.5 rounded text-[9px] font-mono uppercase bg-[#2F4A3E] text-[#C99A44] border border-[#C99A44]/40">
                  Offline Mode
                </span>
              )}
            </div>
            {/* One line only (Case 001 fix, Dec 4, 2026): the header used
                to carry both the slogan and "all in one place," and the
                footer then repeated both. The slogan lives here; the
                footer carries the name and Georgia only. */}
            <p className="text-[11px] sm:text-xs text-[#F4EDE1]/70 font-sans tracking-wide italic">
              "Make the system visible. Make the path clearer."
            </p>
          </div>
        </div>
      </div>
    </header>
  );
};
