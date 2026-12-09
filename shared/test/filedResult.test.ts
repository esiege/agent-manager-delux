import { describe, expect, it } from 'vitest';
import { isFiledResult } from '../src/loops';

describe('isFiledResult', () => {
  it('knows a result that files a task, however the loop words it', () => {
    for (const t of [
      'T-2116 filed: a local player added mid-match trips checkf in PlayerOut when wrecked',
      'Task 2133 filed: Pickups clipped into the highway road, no ring (-91, 7996)',
      'T-2010: filed (kill-feed words in play, seen in the UI Loop\'s match shots)',
      'T-2039: filed: the Hippomixer\'s cement flies out to its special\'s reach (Feedback 564277fb)',
      'Boss task filed: the Iguanacrane\'s crane as its weapon, a hook per phase',
      'Task filed: uncommitted Capybarty hunks in the bestiary files hold the boss chain',
      'Boss 2036: filed from Feedback c81001f6 (the Anacondvoy\'s teeth through its lip: two fangs)',
      'Clunk: filed the Dungroller goo fixes: no white lines, one brown, a splat where it hit',
      'Task 2140 filed: fix the rim on the garage van',
    ])
      expect(isFiledResult(t), t).toBe(true);
  });

  it('keeps work that also filed a task, or files it after other work, as finished work', () => {
    for (const t of [
      'T-2005: filed, coded in the tree, its tours',
      'T-1490: fix committed in the tree, proving; T-2083 clips requeued; Feedback ea99f593 filed',
      'T-1279: map foot (b) landing; T-2045 filed (Map.NoClunkOnTheTabMap needs a test viewport)',
      'Boss 2036 reopened (fangs not seen on film); task filed: the eight bosses\' infographic',
      'Bots 2031: census lighter on memory: each tour\'s peak logged',
      'Weapon 1948 Wire-Guided Missile done (Feedback with clips)',
    ])
      expect(isFiledResult(t), t).toBe(false);
  });
});
