import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api, type ServerConfig, type User } from "./api.ts";

interface AuthState {
  user: User | null;
  config: ServerConfig | null;
  loading: boolean;
  refresh(): Promise<void>;
  setUser(u: User | null): void;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      const r = await api.me();
      setUser(r.user);
      setConfig(r.config);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return <Ctx.Provider value={{ user, config, loading, refresh, setUser }}>{children}</Ctx.Provider>;
}

/** Server config, or null outside the provider (e.g. while loading). */
export function useServerConfig(): ServerConfig | null {
  return useContext(Ctx)?.config ?? null;
}

export function useAuth(): AuthState {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAuth outside AuthProvider");
  return c;
}
