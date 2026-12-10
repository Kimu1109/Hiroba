import { useEffect, useState } from "react";
import { api, type Board, type Guest, type User } from "./api.ts";

/**
 * On a public-edit board, a visitor who is not logged in becomes a guest
 * (created on the server on first need, kept in a cookie). `ready` turns true
 * once that is settled; if it fails the visitor simply stays read-only.
 */
export function useGuest(board: Board | null, user: User | null) {
  const needed = !!board && !user && board.role === "guest";
  const [state, setState] = useState<{ guest: Guest | null; ready: boolean }>({ guest: null, ready: !needed });
  useEffect(() => {
    if (!needed) return setState({ guest: null, ready: true });
    setState((s) => ({ ...s, ready: false }));
    api.ensureGuest().then(
      (r) => setState({ guest: r.guest, ready: true }),
      () => setState({ guest: null, ready: true }),
    );
  }, [needed]);
  return { ...state, setGuest: (guest: Guest) => setState({ guest, ready: true }) };
}
