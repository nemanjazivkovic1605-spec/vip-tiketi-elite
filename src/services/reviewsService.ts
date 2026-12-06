import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  type DocumentData,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { type Review, type ReviewStatus } from '../types';
import { createApprovedReviewReads } from './approvedReviewReads';

const REVIEWS_COLLECTION = 'reviews';

const reviewsCollection = () => collection(db, REVIEWS_COLLECTION);
const reviewDoc = (id: string) => doc(db, REVIEWS_COLLECTION, id);

const toIsoString = (value: unknown) => {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'toDate' in value && typeof (value as { toDate: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  return new Date().toISOString();
};

const normalizeReview = (id: string, data: DocumentData): Review => ({
  id,
  userId: typeof data.userId === 'string' ? data.userId : '',
  name: typeof data.name === 'string' ? data.name : 'Korisnik',
  rating: Math.min(5, Math.max(1, Number(data.rating) || 5)),
  text: typeof data.text === 'string' ? data.text : '',
  status: ['pending', 'approved', 'rejected'].includes(String(data.status)) ? data.status as ReviewStatus : 'pending',
  createdAt: toIsoString(data.createdAt),
  approvedAt: data.approvedAt ? toIsoString(data.approvedAt) : null,
});

const sortReviews = (reviews: Review[]) =>
  [...reviews].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

const approvedReviewReads = createApprovedReviewReads<QueryDocumentSnapshot<DocumentData>>(async (size, after) => {
  const snapshot = await getDocs(query(
    reviewsCollection(),
    where('status', '==', 'approved'),
    orderBy('createdAt', 'desc'),
    ...(after ? [startAfter(after)] : []),
    limit(size),
  ));
  const reviews = snapshot.docs.map((review) => normalizeReview(review.id, review.data()));
  return { rows: sortReviews(reviews), cursor: snapshot.docs.at(-1) };
});

export const reviewsService = {
  getApprovedReviews: approvedReviewReads.read,

  getAllReviews: async (): Promise<Review[]> => {
    const snapshot = await getDocs(query(reviewsCollection(), orderBy('createdAt', 'desc')));
    return snapshot.docs.map((review) => normalizeReview(review.id, review.data()));
  },

  submitReview: async (payload: { userId: string; name: string; rating: number; text: string }): Promise<void> => {
    await setDoc(reviewDoc(payload.userId), {
      userId: payload.userId,
      name: payload.name.trim(),
      rating: Math.min(5, Math.max(1, Number(payload.rating) || 5)),
      text: payload.text.trim(),
      status: 'pending',
      createdAt: serverTimestamp(),
      approvedAt: null,
    });
  },

  approveReview: async (id: string): Promise<void> => {
    await updateDoc(reviewDoc(id), {
      status: 'approved',
      approvedAt: new Date().toISOString(),
    });
    approvedReviewReads.invalidate();
  },

  rejectReview: async (id: string): Promise<void> => {
    await updateDoc(reviewDoc(id), {
      status: 'rejected',
      approvedAt: null,
    });
    approvedReviewReads.invalidate();
  },

  deleteReview: async (id: string): Promise<void> => {
    await deleteDoc(reviewDoc(id));
    approvedReviewReads.invalidate();
  },
};

