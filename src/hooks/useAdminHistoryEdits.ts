import { useCallback, useEffect, useState } from 'react';
import type { Tip } from '../types';

export type AdminHistoryEdit = { id: string; tip: Tip | null };

export function applyAdminHistoryProjectionEdits(tips: Tip[], edits: ReadonlyMap<string, Tip | null>): Tip[] {
  return tips.flatMap(tip => {
    if (!edits.has(tip.id)) return [tip];
    const saved = edits.get(tip.id);
    return saved ? [saved] : [];
  });
}

// A local view overlay for changed records only: no polling, persisted data,
// public-cache mutation, admin permission changes, or extra guest reads.
export function useAdminHistoryEdits(isAdmin: boolean) {
  const [edits, setEdits] = useState<ReadonlyMap<string, Tip | null>>(() => new Map());
  useEffect(() => { if (!isAdmin && edits.size) setEdits(new Map()); }, [isAdmin, edits]);
  const rememberAdminHistoryEdit = useCallback((change: AdminHistoryEdit) => {
    if (isAdmin) setEdits(previous => new Map(previous).set(change.id, change.tip));
  }, [isAdmin]);
  const applyAdminHistoryEdits = useCallback((tips: Tip[]) =>
    isAdmin ? applyAdminHistoryProjectionEdits(tips, edits) : tips, [isAdmin, edits]);
  return { applyAdminHistoryEdits, rememberAdminHistoryEdit };
}
