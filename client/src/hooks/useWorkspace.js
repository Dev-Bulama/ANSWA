import { createContext, useContext } from 'react';

export const WorkspaceContext = createContext(null);

/** { workspace, base } where base is the URL prefix /app/w/:id. */
export function useWorkspace() {
  return useContext(WorkspaceContext);
}

export function wsPath(ws, sub = '') {
  return `/app/w/${ws.id}${sub ? `/${sub}` : ''}`;
}
