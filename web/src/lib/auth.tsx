import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { get, post } from './api';
import type { GlobalRole, OrgRole } from '@shared/types';

export interface Me {
  id: string;
  email: string;
  name: string;
  role: GlobalRole;
  emailNotifications: boolean;
  memberships: { orgId: string; orgName: string; role: OrgRole; canExport: boolean }[];
}

interface AuthCtx {
  user: Me | null;
  loading: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  isStaff: boolean;
  isSuper: boolean;
}

const Ctx = createContext<AuthCtx>(null as any);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      const r = await get<{ user: Me | null }>('/auth/me');
      setUser(r.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  const logout = useCallback(async () => {
    await post('/auth/logout').catch(() => {});
    setUser(null);
  }, []);
  return (
    <Ctx.Provider value={{ user, loading, refresh, logout, isStaff: user?.role === 'admin' || user?.role === 'super_admin', isSuper: user?.role === 'super_admin' }}>
      {children}
    </Ctx.Provider>
  );
}

export const useAuth = () => useContext(Ctx);
