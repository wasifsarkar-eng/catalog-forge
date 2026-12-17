import { useCallback } from 'react';
import { patch, errorMessage } from '../../lib/api';
import { useStoreRef } from '../../store/useStore';
import { useUi } from '../../components/ui';
import type { ProjectSettings } from '@shared/types';

/** Save (partial) project settings and update the store. */
export function useSaveSettings() {
  const store = useStoreRef();
  const ui = useUi();
  return useCallback(
    async (settings: Partial<ProjectSettings>, extra: { name?: string; description?: string } = {}) => {
      // optimistic
      store.setProject({ ...store.project, ...extra, settings: { ...store.project.settings, ...settings } });
      try {
        const r = await patch<{ project: any }>(`/projects/${store.projectId}`, { ...extra, settings });
        store.setProject(r.project);
        return true;
      } catch (e) {
        ui.toast('error', errorMessage(e));
        return false;
      }
    },
    [store, ui],
  );
}
