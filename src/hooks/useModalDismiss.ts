import { useEffect, useRef } from 'react';

type ModalEntry = { id: symbol; close: () => void };
const modalStack: ModalEntry[] = [];
let scrollLock: { html: string; body: string } | null = null;

/**
 * Coordinates Escape handling and page-scroll locking for mounted dialogs.
 * Only the topmost active modal reacts to Escape. Scroll styles and focus are
 * restored after the last modal closes, including when a dialog is nested.
 */
export function useModalDismiss(isOpen: boolean, onClose: () => void) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;

    const id = Symbol('modal');
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (modalStack.length === 0) {
      scrollLock = {
        html: document.documentElement.style.overflow,
        body: document.body.style.overflow,
      };
      document.documentElement.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';
    }
    const entry: ModalEntry = { id, close: () => closeRef.current() };
    modalStack.push(entry);

    const handleKeyDown = (event: KeyboardEvent) => {
      const top = modalStack[modalStack.length - 1];
      if (event.key === 'Escape' && top?.id === id) {
        event.preventDefault();
        event.stopPropagation();
        top.close();
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      const index = modalStack.findIndex((modal) => modal.id === id);
      if (index >= 0) modalStack.splice(index, 1);
      if (modalStack.length === 0 && scrollLock) {
        document.documentElement.style.overflow = scrollLock.html;
        document.body.style.overflow = scrollLock.body;
        scrollLock = null;
        if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
      }
    };
  }, [isOpen]);
}
