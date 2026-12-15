// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLAY_GAMES_ACHIEVEMENTS,
  PLAY_GAMES_LEADERBOARDS,
  isValidPlayGamesId,
} from '../src/games/PlayGamesConfig';
import { defaultSave, migrateSave } from '../src/state/save';

test('play games config: validates IDs and keeps 10 achievement slots', () => {
  assert.equal(PLAY_GAMES_ACHIEVEMENTS.length, 10);
  assert.equal(isValidPlayGamesId('CgkI--Hm6M8OEAIQCw'), true);
  assert.equal(isValidPlayGamesId(''), false);
  assert.equal(isValidPlayGamesId('abc'), false);
  assert.equal(typeof PLAY_GAMES_LEADERBOARDS.distanceChampion, 'string');
});

test('save: playGames distance and unlocked achievements migrate safely', () => {
  const fresh = defaultSave();
  assert.deepEqual(fresh.playGames, { bestDistance: 0, unlocked: [] });

  const migrated = migrateSave({
    playGames: {
      bestDistance: 1420.9,
      unlocked: ['CgkI--Hm6M8OEAIQAQ', '', 123, 'CgkI--Hm6M8OEAIQAQ', 'CgkI--Hm6M8OEAIQBw'],
    },
  });
  assert.equal(migrated.playGames.bestDistance, 1420);
  assert.deepEqual(migrated.playGames.unlocked, ['CgkI--Hm6M8OEAIQAQ', 'CgkI--Hm6M8OEAIQBw']);

  const negative = migrateSave({ playGames: { bestDistance: -50, unlocked: 'bad' } });
  assert.deepEqual(negative.playGames, { bestDistance: 0, unlocked: [] });
});
