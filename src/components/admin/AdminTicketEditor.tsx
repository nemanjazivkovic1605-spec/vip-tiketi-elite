import TicketEditModal from './TicketEditModal';
import { mockTipsService } from '../../services/mockTips';
import { Tip } from '../../types';
import type { AdminHistoryEdit } from '../../hooks/useAdminHistoryEdits';

type AdminTicketEditorProps = {
  tip: Tip | null;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
  onHistoryProjectionChanged?: (edit: AdminHistoryEdit) => void;
};

export default function AdminTicketEditor({ tip, onClose, onChanged, onHistoryProjectionChanged }: AdminTicketEditorProps) {
  if (!tip) return null;

  const handleSave = async (updatedTip: Tip) => {
    await mockTipsService.updateTip(updatedTip);
    if (onHistoryProjectionChanged) {
      // The mutation has already succeeded. An unavailable verification read
      // must not misreport that the save failed or copy private edit contents.
      const projection = await mockTipsService.readAdminHistoryEditProjection(updatedTip.id).catch(() => undefined);
      if (projection !== undefined) onHistoryProjectionChanged({id:updatedTip.id,tip:projection});
    }
    await onChanged();
  };

  const handleDelete = async (tipId: string) => {
    await mockTipsService.deleteTip(tipId);
    onHistoryProjectionChanged?.({id:tipId,tip:null});
    await onChanged();
  };

  return (
    <TicketEditModal
      tip={tip}
      onClose={onClose}
      onSave={handleSave}
      onDelete={handleDelete}
    />
  );
}
