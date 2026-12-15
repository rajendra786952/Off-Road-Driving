// Centralized Google Play Games Services v2 configuration.
// All IDs are read from EXPO_PUBLIC_PLAY_GAMES_* environment variables (.env / EAS env).

const clean = (v: string | undefined): string => (v || '').trim();
const flag = (v: string | undefined, fallback: boolean): boolean =>
  v === undefined || v === '' ? fallback : v === '1' || v === 'true';

/** Play Games resource IDs start with "CgkI" (base64url characters). */
export function isValidPlayGamesId(id: string | undefined | null): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{8,}$/.test(id.trim());
}

export const PLAY_GAMES_ENABLED = flag(process.env.EXPO_PUBLIC_PLAY_GAMES_ENABLED, true);

// Expo Metro only inlines EXPO_PUBLIC_* variables when accessed statically in full.
export const PLAY_GAMES_LEADERBOARDS = {
  distanceChampion: clean(process.env.EXPO_PUBLIC_PLAY_GAMES_LEADERBOARD_DISTANCE),
} as const;

export interface PlayGamesAchievementSlot {
  slot: number;
  key: string;
  id: string;
}

export const PLAY_GAMES_ACHIEVEMENTS: readonly PlayGamesAchievementSlot[] = [
  { slot: 1, key: 'first_win', id: clean(process.env.EXPO_PUBLIC_PLAY_GAMES_ACHIEVEMENT_1) },
  { slot: 2, key: 'ten_levels', id: clean(process.env.EXPO_PUBLIC_PLAY_GAMES_ACHIEVEMENT_2) },
  { slot: 3, key: 'thirty_stars', id: clean(process.env.EXPO_PUBLIC_PLAY_GAMES_ACHIEVEMENT_3) },
  { slot: 4, key: 'five_vehicles', id: clean(process.env.EXPO_PUBLIC_PLAY_GAMES_ACHIEVEMENT_4) },
  { slot: 5, key: 'first_flip', id: clean(process.env.EXPO_PUBLIC_PLAY_GAMES_ACHIEVEMENT_5) },
  { slot: 6, key: 'three_star_win', id: clean(process.env.EXPO_PUBLIC_PLAY_GAMES_ACHIEVEMENT_6) },
  { slot: 7, key: 'kilometer_run', id: clean(process.env.EXPO_PUBLIC_PLAY_GAMES_ACHIEVEMENT_7) },
  { slot: 8, key: 'distance_career', id: clean(process.env.EXPO_PUBLIC_PLAY_GAMES_ACHIEVEMENT_8) },
  { slot: 9, key: 'twenty_five_runs', id: clean(process.env.EXPO_PUBLIC_PLAY_GAMES_ACHIEVEMENT_9) },
  { slot: 10, key: 'world_5_unlocked', id: clean(process.env.EXPO_PUBLIC_PLAY_GAMES_ACHIEVEMENT_10) },
];

export const PLAY_GAMES_ACHIEVEMENT_IDS: readonly string[] = PLAY_GAMES_ACHIEVEMENTS
  .map((a) => a.id)
  .filter((id) => isValidPlayGamesId(id));
