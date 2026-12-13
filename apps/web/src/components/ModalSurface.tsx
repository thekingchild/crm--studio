import { useLayoutEffect, useRef, type ReactNode } from 'react';

// Mount only while open. Native modal dialogs provide focus containment, inert
// background content and return focus to the opener when closed.
export function ModalSurface({ label, className, close, children }: { label: string; className: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    node.showModal();
    node.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
    return () => node.close();
  }, []);
  return (
    <dialog
      className={className}
      aria-label={label}
      ref={ref}
      onCancel={event => {
        event.preventDefault();
        close();
      }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
      }}
    >
      {children}
    </dialog>
  );
}
