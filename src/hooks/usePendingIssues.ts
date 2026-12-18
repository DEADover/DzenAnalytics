import { useMemo } from "react";
import { CONFLICT_REASON, pendingConflictIds } from "../lib/editBases";
import { pendingVersion } from "../lib/pushQueue";
import { useZenmoneyStore } from "../store/useZenmoneyStore";
import { useDraftsStore } from "../store/useDraftsStore";
import { useDeletedStore } from "../store/useDeletedStore";
import { useEditsStore } from "../store/useEditsStore";

/** После правки или отката старая ошибка больше не относится к строке. */
export function usePendingIssues() {
  const issues = useZenmoneyStore((s) => s.pendingIssues);
  const drafts = useDraftsStore((s) => s.drafts);
  const edits = useEditsStore((s) => s.edits);
  const bases = useEditsStore(s => s.bases);
  const removals = useDeletedStore(s => s.conflicts);
  return useMemo(() => {
    const result = new Map<string, string>();
    for (const [id, issue] of Object.entries(issues)) {
      if ((drafts[id] || edits[id]) && issue.version === pendingVersion(drafts[id], edits[id]))
        result.set(id, issue.reason);
    }
    for (const id of pendingConflictIds(edits, bases, removals)) result.set(id, CONFLICT_REASON);
    return result;
  }, [issues, drafts, edits, bases, removals]);
}
