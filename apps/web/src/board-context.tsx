/** What widgets with their own server data (chat, calendar) need to know about the open board. */
import { createContext, useContext, useEffect } from "react";
import type { BoardRole, Guest, GuestPolicy, User } from "./api.ts";
import type { ServerEvent } from "./sync.ts";

export interface BoardContextValue {
  boardId: string;
  role: BoardRole;
  user: User | null;
  guest: Guest | null;
  guestPolicy: GuestPolicy;
  /** this visitor may change widgets (members with edit rights, or guests the policy allows) */
  canEdit: boolean;
  /** false for the local /bench board (no server) */
  online: boolean;
  onEvent(fn: (e: ServerEvent) => void): () => void;
}

export const BoardContext = createContext<BoardContextValue | null>(null);

export function useBoard(): BoardContextValue | null {
  return useContext(BoardContext);
}

/** Run `fn` for server pushes (and reconnects) on this board. */
export function useServerEvents(fn: (e: ServerEvent) => void, deps: unknown[]) {
  const board = useBoard();
  useEffect(() => board?.onEvent(fn), [board, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
}
