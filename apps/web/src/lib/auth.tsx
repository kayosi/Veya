"use client";

import type { MeDto } from "@veya/shared";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { IdentityError, idApi } from "./identity-client";
import { tracker } from "./tracker";

type Status = "loading" | "signedIn" | "signedOut" | "error";
interface AuthValue {
  status: Status;
  me: MeDto | null;
  refresh: () => Promise<void>;
  setMe: (me: MeDto) => void;
  login: (email: string, password: string) => Promise<MeDto>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthValue | null>(null);

/**
 * Holds who is signed in. This is for display and routing only: the API re-checks permission on
 * every request, so nothing here is a security control.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("loading");
  const [me, setMeState] = useState<MeDto | null>(null);

  const refresh = useCallback(async () => {
    try {
      const { user } = await idApi.me();
      setMeState(user);
      setStatus("signedIn");
    } catch (err) {
      if (err instanceof IdentityError && err.status === 401) {
        setMeState(null);
        setStatus("signedOut");
      } else {
        setStatus("error");
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Usage counters (ranking and author insights) run only for a signed-in, verified person.
  const tracking = status === "signedIn" && me?.emailVerified === true;
  useEffect(() => {
    tracker.setEnabled(tracking);
    if (tracking) tracker.visit();
  }, [tracking]);

  const setMe = useCallback((user: MeDto) => {
    setMeState(user);
    setStatus("signedIn");
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      const { user } = await idApi.login(email, password);
      setMe(user);
      return user;
    },
    [setMe],
  );

  const logout = useCallback(async () => {
    try {
      await idApi.logout();
    } finally {
      setMeState(null);
      setStatus("signedOut");
    }
  }, []);

  const value = useMemo(
    () => ({ status, me, refresh, setMe, login, logout }),
    [status, me, refresh, setMe, login, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const v = useContext(AuthContext);
  if (!v) throw new Error("useAuth must be used inside <AuthProvider>");
  return v;
}
