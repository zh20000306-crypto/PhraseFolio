import { ExpressionCard, UserSentenceRecord } from '../types/card';
import { QuotaStatus, UserAccount } from '../types/user';
import { createInitialCards, INITIAL_CARDS, STARTER_CARD_IDS } from '../presets/starterCards';
import { apiRequest, setApiAuthToken } from './api';

const GUEST_DRAFT_KEY = 'nativeflow_guest_draft_v1';
const LEGACY_USERS_KEY = 'nativeflow_users_v2';
const LEGACY_ACTIVE_UID_KEY = 'nativeflow_active_uid_v2';
const LEGACY_CARDS_KEY = 'linguacraft_cards_v1';

export const AVATAR_OPTIONS = ['🦊', '🎓', '🚀', '🌟', '💡', '🦁', '🦉', '🎨', '⚡', '☕'];

interface GuestDraftData {
  cards: ExpressionCard[];
  streak: number;
  lastActiveDate: string | null;
  starterDismissed?: boolean;
}

function hydrateStarterDefinitions(cards: ExpressionCard[]): ExpressionCard[] {
  const initialMap = new Map(INITIAL_CARDS.map((c) => [c.id, c]));
  return cards.map((card) => {
    const initial = initialMap.get(card.id);
    const trimmedExamples = Array.isArray(card.examples) ? card.examples.slice(0, 2) : [];
    return {
      ...card,
      examples: trimmedExamples,
      englishDefinition: card.englishDefinition || initial?.englishDefinition || '',
    };
  });
}

function migrateLegacyStorageToGuestDraft(): GuestDraftData | null {
  try {
    let recoveredCards: ExpressionCard[] = [];
    let recoveredStreak = 0;
    let recoveredLastActiveDate: string | null = null;

    const legacyUsersRaw = localStorage.getItem(LEGACY_USERS_KEY);
    if (legacyUsersRaw) {
      const parsedUsers = JSON.parse(legacyUsersRaw);
      if (Array.isArray(parsedUsers) && parsedUsers.length > 0) {
        const activeId = localStorage.getItem(LEGACY_ACTIVE_UID_KEY);
        const target =
          parsedUsers.find((u: any) => u?.id === activeId) || parsedUsers[0];
        if (target && Array.isArray(target.cards)) {
          recoveredCards = target.cards;
        }
        if (typeof target?.streak === 'number' && target.streak > 0 && typeof target?.lastActiveDate === 'string') {
          recoveredStreak = target.streak;
          recoveredLastActiveDate = target.lastActiveDate;
        }
      }
      // Security cleanup: purge legacy plaintext local accounts after recovering cards
      localStorage.removeItem(LEGACY_USERS_KEY);
      localStorage.removeItem(LEGACY_ACTIVE_UID_KEY);
    }

    if (recoveredCards.length === 0) {
      const legacyCardsRaw = localStorage.getItem(LEGACY_CARDS_KEY);
      if (legacyCardsRaw) {
        const parsed = JSON.parse(legacyCardsRaw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const customCards = parsed.filter(
            (c: ExpressionCard) => c && !STARTER_CARD_IDS.has(c.id)
          );
          recoveredCards = [...createInitialCards(), ...customCards];
        }
      }
    }

    if (recoveredCards.length > 0) {
      const draft: GuestDraftData = {
        cards: hydrateStarterDefinitions(recoveredCards),
        streak: recoveredStreak,
        lastActiveDate: recoveredLastActiveDate,
      };
      saveGuestDraft(draft.cards, draft.streak, draft.lastActiveDate);
      return draft;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function loadGuestDraft(): GuestDraftData {
  try {
    const raw = localStorage.getItem(GUEST_DRAFT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.cards)) {
        const hasCards = parsed.cards.length > 0;
        const explicitlyDismissed = parsed.starterDismissed === true;
        if (hasCards || explicitlyDismissed) {
          const parsedDate =
            typeof parsed.lastActiveDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.lastActiveDate)
              ? parsed.lastActiveDate
              : null;
          return {
            cards: hydrateStarterDefinitions(parsed.cards),
            streak:
              parsedDate && typeof parsed.streak === 'number' && parsed.streak > 0
                ? Math.round(parsed.streak)
                : 0,
            lastActiveDate: parsedDate,
            starterDismissed: explicitlyDismissed,
          };
        }
      }
    }
  } catch {
    // fallback below
  }

  const migrated = migrateLegacyStorageToGuestDraft();
  if (migrated) return migrated;

  return {
    cards: createInitialCards(),
    streak: 0,
    lastActiveDate: null,
    starterDismissed: false,
  };
}

export function saveGuestDraft(
  cards: ExpressionCard[],
  streak: number,
  lastActiveDate: string | null,
  starterDismissed?: boolean
): void {
  try {
    localStorage.setItem(
      GUEST_DRAFT_KEY,
      JSON.stringify({
        cards,
        streak,
        lastActiveDate,
        starterDismissed: Boolean(starterDismissed),
      })
    );
  } catch {
    // ignore quota errors
  }
}

export async function fetchSessionAndQuota(): Promise<{
  user: UserAccount | null;
  quota: QuotaStatus;
}> {
  return apiRequest<{ user: UserAccount | null; quota: QuotaStatus }>('/api/auth/me', {
    method: 'GET',
  });
}

export async function registerWithInvite(params: {
  email: string;
  name: string;
  password: string;
  avatar: string;
  inviteCode: string;
}): Promise<{ token: string; user: UserAccount; quota: QuotaStatus }> {
  return apiRequest<{ token: string; user: UserAccount; quota: QuotaStatus }>(
    '/api/auth/register',
    {
      method: 'POST',
      body: params,
    }
  );
}

export async function loginWithPassword(params: {
  email: string;
  password: string;
}): Promise<{ token: string; user: UserAccount; quota: QuotaStatus }> {
  return apiRequest<{ token: string; user: UserAccount; quota: QuotaStatus }>(
    '/api/auth/login',
    {
      method: 'POST',
      body: params,
    }
  );
}

export async function logoutSession(): Promise<void> {
  try {
    await apiRequest('/api/auth/logout', { method: 'POST' });
  } catch {
    // ignore network errors during logout
  } finally {
    setApiAuthToken(null);
  }
}

export async function updateServerProfile(updates: {
  name?: string;
  avatar?: string;
  dailyGoal?: number;
}): Promise<UserAccount> {
  const res = await apiRequest<{ user: UserAccount }>('/api/auth/profile', {
    method: 'PATCH',
    body: updates,
  });
  return res.user;
}

export async function recordServerCheckIn(date: string): Promise<{
  user: UserAccount;
  streak: number;
  lastActiveDate: string;
  incremented: boolean;
}> {
  return apiRequest<{
    user: UserAccount;
    streak: number;
    lastActiveDate: string;
    incremented: boolean;
  }>('/api/auth/checkin', {
    method: 'POST',
    body: { date },
  });
}

export async function syncLocalCardsToCloud(
  localCards: ExpressionCard[],
  streak: number,
  lastActiveDate: string | null,
  tokenOverride?: string
): Promise<{
  cards: ExpressionCard[];
  syncedCardsCount: number;
  syncedSentencesCount: number;
  user: UserAccount | null;
}> {
  const res = await apiRequest<{
    cards: ExpressionCard[];
    syncedCardsCount: number;
    syncedSentencesCount: number;
    user: UserAccount | null;
  }>('/api/cards/sync', {
    method: 'POST',
    body: { cards: localCards, streak, lastActiveDate },
    tokenOverride,
  });
  return {
    ...res,
    cards: hydrateStarterDefinitions(res.cards || []),
  };
}

export async function fetchCloudCards(): Promise<ExpressionCard[]> {
  const res = await apiRequest<{ cards: ExpressionCard[] }>('/api/cards', {
    method: 'GET',
  });
  return hydrateStarterDefinitions(res.cards || []);
}

export async function saveCloudCard(card: ExpressionCard): Promise<void> {
  await apiRequest('/api/cards', {
    method: 'POST',
    body: { card },
  });
}

export async function updateCloudCard(card: ExpressionCard): Promise<void> {
  await apiRequest(`/api/cards/${encodeURIComponent(card.id)}`, {
    method: 'PATCH',
    body: { card },
  });
}

export async function deleteCloudCard(cardId: string): Promise<void> {
  await apiRequest(`/api/cards/${encodeURIComponent(cardId)}`, {
    method: 'DELETE',
  });
}

export async function saveCloudSentence(
  cardId: string,
  record: UserSentenceRecord
): Promise<void> {
  await apiRequest(`/api/cards/${encodeURIComponent(cardId)}/sentences`, {
    method: 'PUT',
    body: { record },
  });
}
