// Evaluates gameplay runs against centralized Play Games leaderboard & achievement IDs.
// Respects loaded Play Console achievement types (standard vs incremental) so mismatched
// calls are avoided and per-achievement failures never disrupt gameplay.

import type { RunResult } from '../core/world';
import { completedLevels, highestUnlocked, totalStars, type SaveData } from '../state/save';
import { PLAY_GAMES_ACHIEVEMENTS, PLAY_GAMES_LEADERBOARDS, isValidPlayGamesId } from './PlayGamesConfig';
import {
  getPlayGamesState,
  incrementAchievement,
  submitLeaderboardScore,
  unlockAchievement,
} from './PlayGamesService';

function byKey(key: string): string {
  return PLAY_GAMES_ACHIEVEMENTS.find((a) => a.key === key)?.id ?? '';
}

async function triggerAchievement(id: string, condition: boolean, incrementalSteps = 0): Promise<void> {
  if (!isValidPlayGamesId(id)) return;
  const meta = getPlayGamesState().achievements.find((a) => a.id === id);
  if (meta?.state === 'unlocked') return;

  if (meta?.type === 'incremental') {
    if (incrementalSteps > 0) {
      await incrementAchievement(id, incrementalSteps);
    } else if (condition) {
      await incrementAchievement(id, 1);
    }
    return;
  }

  if (condition) {
    await unlockAchievement(id);
  }
}

/** Submit final driving distance to Distance Champion and evaluate the 10 achievements after a run. */
export async function syncRunToPlayGames(save: SaveData, result: RunResult): Promise<void> {
  if (!getPlayGamesState().authenticated) return;

  const distance = Math.max(0, Math.round(result.distance));
  if (distance > 0 && isValidPlayGamesId(PLAY_GAMES_LEADERBOARDS.distanceChampion)) {
    await submitLeaderboardScore(distance, PLAY_GAMES_LEADERBOARDS.distanceChampion);
  }

  const levelsDone = completedLevels(save);
  const starsTotal = totalStars(save);
  const maxUnlocked = highestUnlocked(save);
  const flipsInRun = result.frontFlips + result.backFlips;
  const distSteps = Math.floor(distance / 100);

  await Promise.allSettled([
    triggerAchievement(byKey('first_win'), save.stats.wins >= 1, result.win ? 1 : 0),
    triggerAchievement(byKey('ten_levels'), levelsDone >= 10, result.win ? 1 : 0),
    triggerAchievement(byKey('thirty_stars'), starsTotal >= 30, result.win ? result.stars : 0),
    triggerAchievement(byKey('five_vehicles'), save.unlockedVehicles.length >= 5, 0),
    triggerAchievement(byKey('first_flip'), flipsInRun >= 1, flipsInRun),
    triggerAchievement(byKey('three_star_win'), result.win && result.stars === 3, result.win && result.stars === 3 ? 1 : 0),
    triggerAchievement(byKey('kilometer_run'), distance >= 1000, distSteps),
    triggerAchievement(byKey('distance_career'), save.stats.distance >= 10000, distSteps),
    triggerAchievement(byKey('twenty_five_runs'), save.stats.runs >= 25, 1),
    triggerAchievement(byKey('world_5_unlocked'), maxUnlocked >= 50, result.win ? 1 : 0),
  ]);
}
