/**
 * The presentation tab (slides, full screen) and its presenter window talk
 * over a BroadcastChannel (same browser, same site only).
 *
 *   slides → window  { type: "state", index, slides: [{ id, title }] }   on every change, and when asked
 *                    { type: "ended" }
 *   window → slides  { type: "hello" }                                  please send the state
 *                    { type: "go", index }
 *                    { type: "exit" }
 */
export type PresentMessage =
  | { type: "state"; index: number; slides: { id: string; title: string }[] }
  | { type: "ended" }
  | { type: "hello" }
  | { type: "go"; index: number }
  | { type: "exit" };

export const presentChannel = (boardId: string) => new BroadcastChannel(`hiroba-present-${boardId}`);
