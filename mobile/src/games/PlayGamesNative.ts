// Safe access to the Android PlayGamesModule native bridge.
// Never throws on Web, Expo Go, iOS, or Node unit tests where the native module is absent.
import { NativeModules, Platform } from 'react-native';

export interface PlayGamesPlayer {
  playerId: string;
  displayName: string;
  title: string;
  iconImageUri: string | null;
  hiResImageUri: string | null;
}

export interface NativeAuthStatus {
  available: boolean;
  isAuthenticated: boolean;
  player: PlayGamesPlayer | null;
}

export interface NativeAchievement {
  id: string;
  name: string;
  description: string;
  type: 'standard' | 'incremental';
  state: 'unlocked' | 'revealed' | 'hidden';
  currentSteps: number;
  totalSteps: number;
  lastUpdatedTimestamp: number;
}

export interface PlayGamesNativeBridge {
  isAvailable(): Promise<boolean>;
  initialize(): Promise<NativeAuthStatus>;
  getAuthStatus(): Promise<NativeAuthStatus>;
  signIn(): Promise<NativeAuthStatus>;
  getPlayerInfo(): Promise<PlayGamesPlayer | null>;
  signOut(): Promise<{ supported: boolean; reason: string }>;
  submitLeaderboardScore(leaderboardId: string, score: number): Promise<{ submitted: boolean; leaderboardId: string; score: number }>;
  showLeaderboard(leaderboardId: string): Promise<boolean>;
  loadAchievements(forceReload: boolean): Promise<NativeAchievement[]>;
  unlockAchievement(achievementId: string): Promise<{ unlocked: boolean; achievementId: string }>;
  incrementAchievement(achievementId: string, steps: number): Promise<{ achievementId: string; steps: number; unlocked: boolean }>;
  showAchievements(): Promise<boolean>;
}

let testBridge: PlayGamesNativeBridge | null | undefined;

export function setPlayGamesNativeBridgeForTest(bridge: PlayGamesNativeBridge | null | undefined): void {
  testBridge = bridge;
}

export function getPlayGamesBridge(): PlayGamesNativeBridge | null {
  if (testBridge !== undefined) return testBridge;
  if (Platform.OS !== 'android') return null;
  const mod = NativeModules?.PlayGamesModule as PlayGamesNativeBridge | undefined;
  return mod ?? null;
}
