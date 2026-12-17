import { createContext, useContext, useSyncExternalStore } from 'react';
import type { ProjectStore } from './projectStore';

export const StoreContext = createContext<ProjectStore | null>(null);

/** Returns the project store and re-renders on every store change. */
export function useStore(): ProjectStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useStore outside project');
  useSyncExternalStore(store.subscribe, store.getVersion);
  return store;
}

/** Store access without subscribing (for event handlers). */
export function useStoreRef(): ProjectStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useStoreRef outside project');
  return store;
}
