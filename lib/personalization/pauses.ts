// Day 50: the periods personalization was off. What the user did then is
// never a learning signal, also after they turn it back on: turning it off
// means "don't learn from this", not "learn later". Pure: no I/O.

/** One period with personalization off; `to` is null while it's still off */
export type LearningPause = { from: string; to: string | null };

/** At most this many periods are kept (older ones are past the learning window anyway) */
export const MAX_LEARNING_PAUSES = 50;

/** Whether something done at this moment happened while personalization was off */
export function duringPause(at: Date | null | undefined, pauses: readonly LearningPause[] | null | undefined, now = new Date()): boolean {
  if (!at || !pauses?.length) return false;
  const time = at.getTime();
  return pauses.some((pause) => time >= new Date(pause.from).getTime() && time < (pause.to ? new Date(pause.to).getTime() : now.getTime() + 1));
}
