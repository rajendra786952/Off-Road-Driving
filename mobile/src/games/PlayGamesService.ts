// Reusable Google Play Games Services v2 service for Trail Torque (2D mobile app).
// Handles automatic/interactive sign-in, player profile, "Distance Champion" leaderboard
// submissions & UI, and achievement loading/unlocking/incrementing/UI with deduplication
// and graceful offline/unsupported fallbacks.

import { useSyncExternalStore } from 'react';
import { commitSave, getState } from '../state/store';
import { notify } from '../ui/notice';
import { PLAY_GAMES_ENABLED, PLAY_GAMES_LEADERBOARDS, isValidPlayGamesId } from './PlayGamesConfig';
import {
  getPlayGamesBridge,
  type NativeAchievement,
  type PlayGamesPlayer,
} from './PlayGamesNative';

export type { NativeAchievement as PlayGamesAchievement, PlayGamesPlayer };

export type PlayGamesErrorCode =
  | 'UNSUPPORTED'
  | 'NOT_CONFIGURED'
  | 'NOT_AUTHENTICATED'
  | 'NETWORK_ERROR'
  | 'INVALID_INPUT'
  | 'SDK_ERROR';

export interface PlayGamesResult<T = undefined> {
  ok: boolean;
  data?: T;
  code?: PlayGamesErrorCode;
  message?: string;
  skipped?: boolean;
}

export interface PlayGamesState {
  supported: boolean;
  initialized: boolean;
  authenticated: boolean;
  busy: boolean;
  player: PlayGamesPlayer | null;
  achievements: NativeAchievement[];
  bestSubmittedScore: number;
  lastError: string | null;
}

let state: PlayGamesState = {
  supported: false,
  initialized: false,
  authenticated: false,
  busy: false,
  player: null,
  achievements: [],
  bestSubmittedScore: 0,
  lastError: null,
};

const listeners = new Set<() => void>();
let initPromise: Promise<PlayGamesResult<PlayGamesState>> | null = null;
let signInPromise: Promise<PlayGamesResult<PlayGamesState>> | null = null;
const pendingScores = new Set<string>();
const pendingUnlocks = new Set<string>();

function setState(patch: Partial<PlayGamesState>): PlayGamesState {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
  return state;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePlayGames(): PlayGamesState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

export function getPlayGamesState(): PlayGamesState {
  return state;
}

export function resetPlayGamesStateForTest(): void {
  initPromise = null;
  signInPromise = null;
  pendingScores.clear();
  pendingUnlocks.clear();
  state = {
    supported: false,
    initialized: false,
    authenticated: false,
    busy: false,
    player: null,
    achievements: [],
    bestSubmittedScore: 0,
    lastError: null,
  };
  listeners.forEach((l) => l());
}

function normalizeError(err: unknown): { code: PlayGamesErrorCode; message: string } {
  const e = err as { code?: string; message?: string } | null;
  const rawCode = e?.code || '';
  const message = e?.message || 'Google Play Games request failed';
  if (rawCode === 'NOT_AUTHENTICATED') return { code: 'NOT_AUTHENTICATED', message };
  if (rawCode === 'NETWORK_ERROR') return { code: 'NETWORK_ERROR', message: 'Network unavailable' };
  if (rawCode === 'NOT_CONFIGURED' || rawCode === 'DEVELOPER_ERROR') return { code: 'NOT_CONFIGURED', message };
  return { code: 'SDK_ERROR', message };
}

function recordUnlockedLocally(ids: string[]): void {
  if (!ids.length) return;
  const save = getState().save;
  const existing = new Set(save.playGames.unlocked);
  const added = ids.filter((id) => isValidPlayGamesId(id) && !existing.has(id));
  if (!added.length) return;
  commitSave({
    ...save,
    playGames: {
      ...save.playGames,
      unlocked: [...save.playGames.unlocked, ...added],
    },
  });
}

function recordBestDistanceLocally(score: number): void {
  const save = getState().save;
  if (score <= save.playGames.bestDistance) return;
  commitSave({
    ...save,
    playGames: {
      ...save.playGames,
      bestDistance: score,
    },
  });
}

/** Initialize Play Games v2 SDK, check silent sign-in status, and preload achievements when signed in. */
export async function initializeGooglePlayGames(): Promise<PlayGamesResult<PlayGamesState>> {
  if (!PLAY_GAMES_ENABLED) {
    return { ok: false, code: 'UNSUPPORTED', message: 'Play Games Services disabled' };
  }
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const bridge = getPlayGamesBridge();
    const savedBest = getState().save.playGames.bestDistance;
    if (!bridge) {
      const next = setState({
        supported: false,
        initialized: true,
        authenticated: false,
        player: null,
        bestSubmittedScore: Math.max(state.bestSubmittedScore, savedBest),
      });
      return { ok: false, code: 'UNSUPPORTED', message: 'Play Games Services is only available in Android app builds', data: next };
    }

    try {
      const available = await bridge.isAvailable();
      if (!available) {
        const next = setState({
          supported: false,
          initialized: true,
          authenticated: false,
          player: null,
          bestSubmittedScore: Math.max(state.bestSubmittedScore, savedBest),
        });
        return { ok: false, code: 'NOT_CONFIGURED', message: 'PLAY_GAMES_APP_ID is not configured', data: next };
      }

      const auth = await bridge.initialize();
      const next = setState({
        supported: true,
        initialized: true,
        authenticated: auth.isAuthenticated,
        player: auth.player,
        lastError: null,
        bestSubmittedScore: Math.max(state.bestSubmittedScore, savedBest),
      });

      if (auth.isAuthenticated) {
        await loadAchievements(false);
      }

      return { ok: true, data: getPlayGamesState() ?? next };
    } catch (err) {
      const { code, message } = normalizeError(err);
      const next = setState({
        supported: true,
        initialized: true,
        authenticated: false,
        lastError: message,
        bestSubmittedScore: Math.max(state.bestSubmittedScore, savedBest),
      });
      return { ok: false, code, message, data: next };
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

/** Trigger interactive Play Games sign-in when automatic sign-in has not authenticated the user. */
export async function signInToGooglePlayGames(): Promise<PlayGamesResult<PlayGamesState>> {
  if (signInPromise) return signInPromise;
  const bridge = getPlayGamesBridge();
  if (!PLAY_GAMES_ENABLED || !bridge) {
    return { ok: false, code: 'UNSUPPORTED', message: 'Play Games sign-in is only available in the Android build' };
  }

  signInPromise = (async () => {
    setState({ busy: true, lastError: null });
    try {
      const available = await bridge.isAvailable();
      if (!available) {
        setState({ supported: false, busy: false, lastError: 'Play Games is not configured in this build' });
        return { ok: false, code: 'NOT_CONFIGURED', message: 'Play Games is not configured in this build' };
      }

      const auth = await bridge.signIn();
      const next = setState({
        supported: true,
        initialized: true,
        authenticated: auth.isAuthenticated,
        player: auth.player,
        busy: false,
        lastError: auth.isAuthenticated
          ? null
          : 'Play Games returned unauthenticated (check APK SHA-1 credential & tester account in Play Console / OAuth consent).',
      });

      if (auth.isAuthenticated) {
        await loadAchievements(true);
        return { ok: true, data: getPlayGamesState() ?? next };
      }
      return { ok: false, code: 'NOT_AUTHENTICATED', message: 'Sign-in did not complete', data: next };
    } catch (err) {
      const { code, message } = normalizeError(err);
      setState({ busy: false, lastError: message });
      return { ok: false, code, message };
    } finally {
      signInPromise = null;
    }
  })();

  return signInPromise;
}

/** Play Games v2 removed in-app signOut(); returns an explicit capability status. */
export async function signOutFromGooglePlayGames(): Promise<{ supported: boolean; message: string }> {
  const bridge = getPlayGamesBridge();
  if (!bridge) {
    return {
      supported: false,
      message: 'Google Play Games Services v2 does not support in-app sign-out.',
    };
  }
  const res = await bridge.signOut().catch(() => ({
    supported: false,
    reason: 'Google Play Games Services v2 does not support in-app sign-out.',
  }));
  return { supported: res.supported, message: res.reason };
}

/** Fetch the currently authenticated Play Games player profile, or null if signed out/unsupported. */
export async function getPlayerInfo(): Promise<PlayGamesResult<PlayGamesPlayer | null>> {
  const bridge = getPlayGamesBridge();
  if (!PLAY_GAMES_ENABLED || !bridge) {
    return { ok: false, code: 'UNSUPPORTED', data: null, message: 'Play Games unavailable on this platform' };
  }
  try {
    if (!state.initialized) await initializeGooglePlayGames();
    if (!state.authenticated) {
      const auth = await bridge.getAuthStatus();
      setState({ authenticated: auth.isAuthenticated, player: auth.player });
      if (!auth.isAuthenticated) {
        return { ok: false, code: 'NOT_AUTHENTICATED', data: null, message: 'Player is not signed in' };
      }
    }
    const player = await bridge.getPlayerInfo();
    setState({ player, lastError: null });
    return { ok: true, data: player };
  } catch (err) {
    const { code, message } = normalizeError(err);
    setState({ lastError: message });
    return { ok: false, code, data: null, message };
  }
}

async function ensureAuthenticated(): Promise<PlayGamesResult<PlayGamesState>> {
  if (!state.initialized) {
    await initializeGooglePlayGames();
  }
  if (state.authenticated) return { ok: true, data: state };
  return signInToGooglePlayGames();
}

function notifyAuthFailure(auth: PlayGamesResult<PlayGamesState>, feature: 'the leaderboard' | 'achievements'): void {
  if (auth.code === 'NOT_CONFIGURED') {
    notify(
      auth.message?.includes('status 10') || auth.message?.includes('DEVELOPER_ERROR')
        ? 'Play Games setup mismatch: add this APK SHA-1 & tester in Play Console.'
        : 'Play Games App ID is missing in this build.',
      'info',
    );
    return;
  }
  if (auth.code === 'NETWORK_ERROR') {
    notify('Connect to the internet to sign in to Google Play Games.', 'info');
    return;
  }
  notify(
    auth.message
      ? `Sign in failed (${auth.message}). Open Settings -> PLAY GAMES for details.`
      : `Sign in to Google Play Games to view ${feature}.`,
    'info',
  );
}

/**
 * Submit a driving distance in meters to the Distance Champion leaderboard.
 * Deduplicates against local best score and concurrent submissions to avoid redundant calls.
 */
export async function submitLeaderboardScore(
  distanceMeters: number,
  leaderboardId: string = PLAY_GAMES_LEADERBOARDS.distanceChampion,
): Promise<PlayGamesResult<{ score: number; leaderboardId: string }>> {
  const score = Math.max(0, Math.round(Number(distanceMeters) || 0));
  if (!isValidPlayGamesId(leaderboardId) || score <= 0) {
    return { ok: false, code: 'INVALID_INPUT', message: 'Invalid leaderboard ID or zero distance' };
  }

  const savedBest = getState().save.playGames.bestDistance;
  const knownBest = Math.max(state.bestSubmittedScore, savedBest);
  if (score <= knownBest) {
    return {
      ok: true,
      skipped: true,
      data: { score, leaderboardId },
      message: 'Score did not exceed previously submitted best distance',
    };
  }

  const dedupeKey = `${leaderboardId}:${score}`;
  if (pendingScores.has(dedupeKey)) {
    return { ok: true, skipped: true, data: { score, leaderboardId } };
  }

  const bridge = getPlayGamesBridge();
  if (!PLAY_GAMES_ENABLED || !bridge) {
    return { ok: false, code: 'UNSUPPORTED', message: 'Leaderboard submission requires the Android build' };
  }

  if (!state.initialized) {
    await initializeGooglePlayGames();
  }
  if (!state.authenticated) {
    return { ok: false, code: 'NOT_AUTHENTICATED', message: 'Player not signed into Google Play Games' };
  }

  pendingScores.add(dedupeKey);
  try {
    const res = await bridge.submitLeaderboardScore(leaderboardId, score);
    setState({
      bestSubmittedScore: Math.max(state.bestSubmittedScore, score),
      lastError: null,
    });
    recordBestDistanceLocally(score);
    return { ok: true, data: { score: res.score, leaderboardId: res.leaderboardId } };
  } catch (err) {
    const { code, message } = normalizeError(err);
    setState({ lastError: message });
    return { ok: false, code, message };
  } finally {
    pendingScores.delete(dedupeKey);
  }
}

/** Open the native Google Play Games global leaderboard UI (Distance Champion by default). */
export async function showLeaderboard(
  leaderboardId: string = PLAY_GAMES_LEADERBOARDS.distanceChampion,
): Promise<PlayGamesResult<boolean>> {
  const bridge = getPlayGamesBridge();
  if (!PLAY_GAMES_ENABLED || !bridge) {
    notify('Leaderboards are available in the Android Play Store build.', 'info');
    return { ok: false, code: 'UNSUPPORTED', message: 'Native leaderboard requires Android build' };
  }
  if (!isValidPlayGamesId(leaderboardId)) {
    notify('Leaderboard ID is not configured.', 'info');
    return { ok: false, code: 'INVALID_INPUT', message: 'Leaderboard ID is not configured' };
  }

  const auth = await ensureAuthenticated();
  if (!auth.ok) {
    notifyAuthFailure(auth, 'the leaderboard');
    return { ok: false, code: auth.code ?? 'NOT_AUTHENTICATED', message: auth.message };
  }

  try {
    await bridge.showLeaderboard(leaderboardId);
    setState({ lastError: null });
    return { ok: true, data: true };
  } catch (err) {
    const { code, message } = normalizeError(err);
    setState({ lastError: message });
    notify(code === 'NETWORK_ERROR' ? 'Connect to the internet to view rankings.' : 'Could not open leaderboard right now.', 'info');
    return { ok: false, code, message };
  }
}

/** Load achievement metadata and progress from Google Play Games. */
export async function loadAchievements(forceReload = false): Promise<PlayGamesResult<NativeAchievement[]>> {
  const bridge = getPlayGamesBridge();
  if (!PLAY_GAMES_ENABLED || !bridge) {
    return { ok: false, code: 'UNSUPPORTED', data: [], message: 'Achievements require the Android build' };
  }

  if (!state.initialized) {
    await initializeGooglePlayGames();
  }
  if (!state.authenticated) {
    return { ok: false, code: 'NOT_AUTHENTICATED', data: [], message: 'Player is not signed in' };
  }

  try {
    const list = await bridge.loadAchievements(forceReload);
    setState({ achievements: list, lastError: null });
    recordUnlockedLocally(list.filter((a) => a.state === 'unlocked').map((a) => a.id));
    return { ok: true, data: list };
  } catch (err) {
    const { code, message } = normalizeError(err);
    setState({ lastError: message });
    return { ok: false, code, data: state.achievements, message };
  }
}

function isAchievementKnownUnlocked(achievementId: string): boolean {
  if (getState().save.playGames.unlocked.includes(achievementId)) return true;
  const cached = state.achievements.find((a) => a.id === achievementId);
  return cached?.state === 'unlocked';
}

/** Unlock a standard achievement if it is not already unlocked. */
export async function unlockAchievement(
  achievementId: string,
): Promise<PlayGamesResult<{ achievementId: string; unlocked: boolean }>> {
  if (!isValidPlayGamesId(achievementId)) {
    return { ok: false, code: 'INVALID_INPUT', message: 'Invalid achievement ID' };
  }
  if (isAchievementKnownUnlocked(achievementId)) {
    return { ok: true, skipped: true, data: { achievementId, unlocked: true } };
  }
  if (pendingUnlocks.has(achievementId)) {
    return { ok: true, skipped: true, data: { achievementId, unlocked: false } };
  }

  const bridge = getPlayGamesBridge();
  if (!PLAY_GAMES_ENABLED || !bridge) {
    return { ok: false, code: 'UNSUPPORTED', message: 'Achievements require the Android build' };
  }
  if (!state.authenticated) {
    return { ok: false, code: 'NOT_AUTHENTICATED', message: 'Player is not signed in' };
  }

  pendingUnlocks.add(achievementId);
  try {
    const res = await bridge.unlockAchievement(achievementId);
    if (res.unlocked) {
      recordUnlockedLocally([achievementId]);
      setState({
        achievements: state.achievements.map((a) => (a.id === achievementId ? { ...a, state: 'unlocked' } : a)),
        lastError: null,
      });
    }
    return { ok: true, data: { achievementId, unlocked: res.unlocked } };
  } catch (err) {
    const { code, message } = normalizeError(err);
    setState({ lastError: message });
    return { ok: false, code, message };
  } finally {
    pendingUnlocks.delete(achievementId);
  }
}

/** Increment an incremental achievement by `steps` if it is not already unlocked. */
export async function incrementAchievement(
  achievementId: string,
  steps = 1,
): Promise<PlayGamesResult<{ achievementId: string; steps: number; unlocked: boolean }>> {
  const count = Math.floor(Number(steps) || 0);
  if (!isValidPlayGamesId(achievementId) || count <= 0) {
    return { ok: false, code: 'INVALID_INPUT', message: 'Invalid achievement ID or step count' };
  }
  if (isAchievementKnownUnlocked(achievementId)) {
    return { ok: true, skipped: true, data: { achievementId, steps: count, unlocked: true } };
  }

  const bridge = getPlayGamesBridge();
  if (!PLAY_GAMES_ENABLED || !bridge) {
    return { ok: false, code: 'UNSUPPORTED', message: 'Achievements require the Android build' };
  }
  if (!state.authenticated) {
    return { ok: false, code: 'NOT_AUTHENTICATED', message: 'Player is not signed in' };
  }

  try {
    const res = await bridge.incrementAchievement(achievementId, count);
    if (res.unlocked) {
      recordUnlockedLocally([achievementId]);
      setState({
        achievements: state.achievements.map((a) => (a.id === achievementId ? { ...a, state: 'unlocked' } : a)),
        lastError: null,
      });
    }
    return { ok: true, data: res };
  } catch (err) {
    const { code, message } = normalizeError(err);
    setState({ lastError: message });
    return { ok: false, code, message };
  }
}

/** Open the native Google Play Games Achievements screen. */
export async function showAchievements(): Promise<PlayGamesResult<boolean>> {
  const bridge = getPlayGamesBridge();
  if (!PLAY_GAMES_ENABLED || !bridge) {
    notify('Achievements are available in the Android Play Store build.', 'info');
    return { ok: false, code: 'UNSUPPORTED', message: 'Native achievements UI requires Android build' };
  }

  const auth = await ensureAuthenticated();
  if (!auth.ok) {
    notifyAuthFailure(auth, 'achievements');
    return { ok: false, code: auth.code ?? 'NOT_AUTHENTICATED', message: auth.message };
  }

  try {
    await bridge.showAchievements();
    setState({ lastError: null });
    return { ok: true, data: true };
  } catch (err) {
    const { code, message } = normalizeError(err);
    setState({ lastError: message });
    notify(code === 'NETWORK_ERROR' ? 'Connect to the internet to view achievements.' : 'Could not open achievements right now.', 'info');
    return { ok: false, code, message };
  }
}
