import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Native modal semantics keep focus inside the panel and restore it on close. */
export function Modal({ children, className, labelledBy, onDismiss }: { children: ReactNode; className: string; labelledBy: string; onDismiss?: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={ref} className={`native-modal ${className}`} aria-labelledby={labelledBy}
    onCancel={(event) => { event.preventDefault(); onDismiss?.(); }}
    onMouseDown={(event) => { if (event.target === event.currentTarget) onDismiss?.(); }}>
    {children}
  </dialog>;
}
