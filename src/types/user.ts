import { ExpressionCard } from './card';

export interface QuotaStatus {
  mode: 'guest' | 'user';
  used: number;
  limit: number;
  remaining: number;
  resetLabel: string;
  // Enhanced tiering & permanent credit pack fields
  trialActive?: boolean;
  trialDaysLeft?: number;
  paidCredits?: number;
  batchUsed?: number;
  batchLimit?: number;
  batchRemaining?: number;
  voiceUsed?: number;
  voiceLimit?: number;
  voiceRemaining?: number;
  assistUsed?: number;
  assistLimit?: number;
  assistRemaining?: number;
}

export interface UserAccount {
  id: string;
  email: string;
  name: string;
  avatar: string;
  dailyGoal: number;
  streak: number;
  lastActiveDate?: string | null;
  inviteCodeUsed?: string | null;
  paidAiCredits?: number;
  createdAt: string;
  cards?: ExpressionCard[];
}

export interface AuthState {
  currentUser: UserAccount | null;
  isAuthenticated: boolean;
}
