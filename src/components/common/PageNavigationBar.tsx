import React from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Terminal,
  Bot,
  Landmark,
  BookmarkCheck,
  FolderOpen,
  Home
} from 'lucide-react';
import { AppMode, TranslationResult, FullApplicationPackage, TrackerItem, DecisionHistoryEntry } from '../../types';

interface PageNavigationBarProps {
  currentMode: AppMode;
  onSelectMode: (mode: AppMode) => void;
  currentTranslation?: TranslationResult | null;
  applicationPackages?: FullApplicationPackage[];
  trackerItems?: TrackerItem[];
  decisionHistory?: DecisionHistoryEntry[];
  onOpenSavedSessions: () => void;
  isOffline?: boolean;
}

const CORE_PAGE_SEQUENCE: { mode: AppMode; pageNumber: number; label: string; shortTitle: string }[] = [
  { mode: 'translator', pageNumber: 1, label: 'Mode 1: Capability Translator', shortTitle: 'Translator' },
  { mode: 'resume_builder', pageNumber: 2, label: 'Mode 2: Resume & Letter', shortTitle: 'Resume' },
  { mode: 'tracker', pageNumber: 3, label: 'Mode 3: Application Tracker', shortTitle: 'Tracker' },
  { mode: 'decision_tree', pageNumber: 4, label: 'Mode 4: Reentry Decision Tree', shortTitle: 'Decision Tree' },
];

export const PageNavigationBar: React.FC<PageNavigationBarProps> = ({
  currentMode,
  onSelectMode,
  currentTranslation = null,
  applicationPackages = [],
  trackerItems = [],
  decisionHistory = [],
  onOpenSavedSessions,
}) => {
  const currentIndex = CORE_PAGE_SEQUENCE.findIndex((p) => p.mode === currentMode);
  const isCorePage = currentIndex !== -1;
  const currentPageInfo = isCorePage ? CORE_PAGE_SEQUENCE[currentIndex] : null;

  const handlePrev = () => {
    if (currentIndex > 0) {
      onSelectMode(CORE_PAGE_SEQUENCE[currentIndex - 1].mode);
    } else if (currentIndex === 0) {
      onSelectMode('unified');
    }
  };

  const handleNext = () => {
    if (currentIndex >= 0 && currentIndex < CORE_PAGE_SEQUENCE.length - 1) {
      onSelectMode(CORE_PAGE_SEQUENCE[currentIndex + 1].mode);
    } else if (currentIndex === CORE_PAGE_SEQUENCE.length - 1) {
      onSelectMode('advisor');
    }
  };

  return (
    <div className="border-t border-[#2B2B2B] bg-[#0E1512]/95 backdrop-blur-md p-3 sm:p-4 rounded-2xl shadow-xl mt-8 space-y-3">
      {/* Top Bar: Progression & Previous/Next Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        {/* Progression Status Indicator */}
        <div className="flex items-center gap-2.5">
          <img src="/icon.svg" alt="RealReentryRegister emblem" className="w-8 h-8 rounded-lg border border-[#C99A44]/40 object-cover shrink-0" />
          <span className="text-xs font-mono font-bold uppercase tracking-wider text-[#C99A44]">
            {isCorePage ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#2F4A3E] text-[#F4EDE1] border border-[#C99A44]/40">
                <span>Page {currentPageInfo?.pageNumber} of 4</span>
                <span className="text-[#C99A44]">•</span>
                <span>{currentPageInfo?.shortTitle}</span>
              </span>
            ) : currentMode === 'unified' ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-stone-800 text-[#F4EDE1] border border-[#2B2B2B]">
                <Terminal className="w-3.5 h-3.5 text-[#C99A44]" />
                <span>Home — All Tools</span>
              </span>
            ) : currentMode === 'advisor' ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-stone-800 text-sky-400 border border-sky-800/40">
                <Bot className="w-3.5 h-3.5" />
                <span>Reentry AI Advisor</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-stone-800 text-[#F4EDE1] border border-[#2B2B2B]">
                <Landmark className="w-3.5 h-3.5 text-emerald-400" />
                <span>Georgia Resource Vault</span>
              </span>
            )}
          </span>

          <span className="text-[11px] text-[#F4EDE1]/50 hidden md:inline">
            Non-gated navigation: jump to any step at any time
          </span>
        </div>

        {/* Action Buttons: Back to Home, Saved on this device, Prev, Next */}
        <div className="flex items-center gap-2 self-end sm:self-center">
          {/* Back to the first screen. The old header navigation grid used to be the
              only way back from the Vault / Advisor screens (Prev does nothing there);
              this small link replaces it (2026-11-12). */}
          {currentMode !== 'unified' && (
            <button
              id="page-nav-back-to-start-btn"
              type="button"
              onClick={() => onSelectMode('unified')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] rounded-lg text-xs font-medium text-[#F4EDE1]/85 hover:text-[#F4EDE1] bg-stone-800 hover:bg-stone-700 border border-[#2B2B2B] transition-colors"
            >
              <Home className="w-3.5 h-3.5 text-[#C99A44]" />
              <span>Home</span>
            </button>
          )}

          <button
            id="bottom-saved-sessions-btn"
            type="button"
            onClick={onOpenSavedSessions}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] rounded-lg text-xs font-medium text-[#C99A44] bg-black/60 hover:bg-black/90 border border-[#2B2B2B] hover:border-[#C99A44]/50 transition-colors"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[#C99A44]" />
            <span>Saved on this device</span>
          </button>

          {/* Previous Step */}
          <button
            id="page-nav-prev-btn"
            type="button"
            onClick={handlePrev}
            disabled={currentIndex === -1 && currentMode === 'unified'}
            className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[44px] rounded-lg text-xs font-medium text-[#F4EDE1]/80 hover:text-[#F4EDE1] bg-stone-800 hover:bg-stone-700 disabled:opacity-40 disabled:cursor-not-allowed border border-[#2B2B2B] transition-colors"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Prev</span>
          </button>

          {/* Next Step */}
          <button
            id="page-nav-next-btn"
            type="button"
            onClick={handleNext}
            disabled={currentMode === 'advisor'}
            className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[44px] rounded-lg text-xs font-bold text-[#0E1512] bg-[#C99A44] hover:bg-[#b88c3a] disabled:opacity-40 disabled:cursor-not-allowed shadow-md transition-colors"
          >
            <span>Next</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
