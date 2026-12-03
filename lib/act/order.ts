/**
 * Round 44 (HOLLER_ACT_ON_CARD): "I'm on it" cards (status saved) go to the top of the feed. A stable move: the cards keep their order inside
 * each part, so the feed's own ranking still decides which On it card is first and which new card is first.
 */
export function onItFirst<T extends { status: string }>(rows: readonly T[]): T[] {
  return [...rows.filter((r) => r.status === 'saved'), ...rows.filter((r) => r.status !== 'saved')];
}
