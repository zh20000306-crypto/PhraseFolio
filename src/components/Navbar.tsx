import React, { useRef } from 'react';
import {
  Flame,
  Calendar,
  PlusCircle,
  Library,
} from 'lucide-react';
import { ExpressionCard } from '../types/card';
import { QuotaStatus, UserAccount } from '../types/user';
import { getDueCards } from '../utils/srs';
import { ReviewGoals } from '../utils/reviewSettings';
import { UserProfileMenu } from './UserProfileMenu';
import { BrandLogo } from './BrandLogo';

interface NavbarProps {
  currentTab: 'review' | 'library' | 'add';
  setCurrentTab: (tab: 'review' | 'library' | 'add') => void;
  cards: ExpressionCard[];
  streak: number;
  user: UserAccount | null;
  quota: QuotaStatus | null;
  reviewGoals: ReviewGoals;
  onUpdateReviewGoals: (nextGoals: ReviewGoals) => void;
  onOpenAuth: (mode?: 'login' | 'register') => void;
  onOpenCreditPack?: (reason?: string) => void;
  onUserUpdated: (user: UserAccount) => void;
  onLogout: () => void;
  onOpenAdmin?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentTab,
  setCurrentTab,
  cards,
  streak,
  user,
  quota,
  reviewGoals,
  onUpdateReviewGoals,
  onOpenAuth,
  onOpenCreditPack,
  onUserUpdated,
  onLogout,
  onOpenAdmin,
}) => {
  const dueCards = getDueCards(cards);
  const logoTapsRef = useRef<number[]>([]);

  const handleBrandClick = () => {
    setCurrentTab('review');
    if (!onOpenAdmin) return;
    const now = Date.now();
    const recent = logoTapsRef.current.filter((t) => now - t <= 2000);
    recent.push(now);
    if (recent.length >= 5) {
      logoTapsRef.current = [];
      onOpenAdmin();
    } else {
      logoTapsRef.current = recent;
    }
  };

  return (
    <header className="sticky top-0 z-40 bg-[#FFFEFA]/95 dark:bg-stone-900/95 backdrop-blur-md border-b border-[#EAE2D6] dark:border-stone-800 transition-colors">
      <div className="max-w-6xl mx-auto px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-6">
        {/* Brand */}
        <div
          onClick={handleBrandClick}
          className="flex items-center space-x-2.5 sm:space-x-3 cursor-pointer group select-none min-w-0 shrink-0"
        >
          <BrandLogo className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl shadow-sm shadow-stone-900/15 dark:ring-1 dark:ring-stone-700/80 group-hover:scale-105 transition-transform shrink-0" />
          <div className="min-w-0">
            <div className="flex items-baseline space-x-1.5">
              <span className="font-serif font-bold text-[19px] sm:text-[21px] text-stone-900 dark:text-stone-100 tracking-[-0.01em] whitespace-nowrap leading-none">
                PhraseFolio
              </span>
            </div>
            <p className="text-[11px] text-stone-500 dark:text-stone-400 hidden lg:block tracking-wide whitespace-nowrap mt-0.5">
              积累地道表达 · 生活语境 · 智能复习
            </p>
          </div>
        </div>

        {/* Center Navigation Tabs (Desktop & Tablet) */}
        <nav className="hidden sm:flex items-center p-1 rounded-xl bg-[#F3ECE1] dark:bg-stone-800/80 border border-[#E6DDD0] dark:border-stone-700/60 space-x-0.5 shrink-0">
          <button
            type="button"
            onClick={() => setCurrentTab('review')}
            className={`relative px-3.5 py-1.5 rounded-lg text-sm font-medium transition-all flex items-center space-x-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              currentTab === 'review'
                ? 'bg-[#FFFEFA] dark:bg-stone-900 text-amber-900 dark:text-amber-300 shadow-xs font-semibold'
                : 'text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white'
            }`}
          >
            <Calendar className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
            <span>复习</span>
            {dueCards.length > 0 && (
              <span className="ml-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-bold font-mono tabular-nums bg-amber-600 text-white dark:bg-amber-500 dark:text-stone-950">
                {dueCards.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setCurrentTab('library')}
            className={`px-3.5 py-1.5 rounded-lg text-sm font-medium transition-all flex items-center space-x-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              currentTab === 'library'
                ? 'bg-[#FFFEFA] dark:bg-stone-900 text-amber-900 dark:text-amber-300 shadow-xs font-semibold'
                : 'text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white'
            }`}
          >
            <Library className="w-3.5 h-3.5 shrink-0" />
            <span>词库</span>
            <span className="text-[11px] opacity-75 font-mono tabular-nums">
              ({cards.length})
            </span>
          </button>

          <button
            type="button"
            onClick={() => setCurrentTab('add')}
            className={`px-3.5 py-1.5 rounded-lg text-sm font-medium transition-all flex items-center space-x-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              currentTab === 'add'
                ? 'bg-[#FFFEFA] dark:bg-stone-900 text-amber-900 dark:text-amber-300 shadow-xs font-semibold'
                : 'text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white'
            }`}
          >
            <PlusCircle className="w-3.5 h-3.5 shrink-0" />
            <span>录入</span>
          </button>
        </nav>

        {/* Right Stats & User Profile */}
        <div className="flex items-center space-x-2 shrink-0">
          <div className="hidden md:flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-[#F6EBDA] dark:bg-amber-400/10 border border-amber-300/50 dark:border-amber-500/20 text-amber-900 dark:text-amber-300 text-xs font-semibold whitespace-nowrap shrink-0">
            <Flame className="w-3.5 h-3.5 fill-current text-amber-600 dark:text-amber-400" />
            <span className="font-mono tabular-nums">{streak}天打卡</span>
          </div>

          <UserProfileMenu
            user={user}
            quota={quota}
            cards={cards}
            streak={streak}
            reviewGoals={reviewGoals}
            onUpdateReviewGoals={onUpdateReviewGoals}
            onOpenAuth={onOpenAuth}
            onOpenCreditPack={onOpenCreditPack}
            onUserUpdated={onUserUpdated}
            onLogout={onLogout}
          />
        </div>
      </div>

      {/* Mobile Full-Width Navigation Row (<640px) */}
      <div className="sm:hidden px-3 pb-2.5">
        <nav className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#F3ECE1] dark:bg-stone-800/80 border border-[#E6DDD0] dark:border-stone-700/60">
          <button
            type="button"
            onClick={() => setCurrentTab('review')}
            className={`py-1.5 px-2 rounded-lg text-xs font-medium transition-all flex items-center justify-center space-x-1 cursor-pointer whitespace-nowrap ${
              currentTab === 'review'
                ? 'bg-[#FFFEFA] dark:bg-stone-900 text-amber-900 dark:text-amber-300 shadow-xs font-semibold'
                : 'text-stone-600 dark:text-stone-300'
            }`}
          >
            <Calendar className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
            <span>复习</span>
            {dueCards.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold font-mono tabular-nums bg-amber-600 text-white dark:bg-amber-500 dark:text-stone-950">
                {dueCards.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setCurrentTab('library')}
            className={`py-1.5 px-2 rounded-lg text-xs font-medium transition-all flex items-center justify-center space-x-1 cursor-pointer whitespace-nowrap ${
              currentTab === 'library'
                ? 'bg-[#FFFEFA] dark:bg-stone-900 text-amber-900 dark:text-amber-300 shadow-xs font-semibold'
                : 'text-stone-600 dark:text-stone-300'
            }`}
          >
            <Library className="w-3.5 h-3.5 shrink-0" />
            <span>词库</span>
            <span className="text-[10px] opacity-75 font-mono tabular-nums">
              ({cards.length})
            </span>
          </button>

          <button
            type="button"
            onClick={() => setCurrentTab('add')}
            className={`py-1.5 px-2 rounded-lg text-xs font-medium transition-all flex items-center justify-center space-x-1 cursor-pointer whitespace-nowrap ${
              currentTab === 'add'
                ? 'bg-[#FFFEFA] dark:bg-stone-900 text-amber-900 dark:text-amber-300 shadow-xs font-semibold'
                : 'text-stone-600 dark:text-stone-300'
            }`}
          >
            <PlusCircle className="w-3.5 h-3.5 shrink-0" />
            <span>录入</span>
          </button>
        </nav>
      </div>
    </header>
  );
};
