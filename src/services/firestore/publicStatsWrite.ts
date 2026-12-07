import { doc, runTransaction, type Firestore, type Transaction } from 'firebase/firestore';
import type { Tip } from '../../types';
import { preparePublicStatsUpdate } from '../../utils/publicStats';

export async function writeTicketWithPublicStats(
  firestore: Firestore,
  id: string,
  ticket: Tip | null,
  writeTicket?: (transaction: Transaction) => void,
) {
  await runTransaction(firestore, async (transaction) => {
  const reference = (path: string) => doc(firestore, path);
  const applyStats = await preparePublicStatsUpdate(transaction, reference, id, ticket);
  writeTicket?.(transaction);
  if (ticket) transaction.set(reference(`publicStatsTickets/${id}`), ticket);
  else transaction.delete(reference(`publicStatsTickets/${id}`));
  applyStats(transaction);
  });
}
