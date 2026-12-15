import type React from "react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

let openDialogCount = 0;
const inertElements: Array<{
  element: HTMLElement;
  prevInert: boolean;
  prevAriaHidden: string | null;
}> = [];

function lockBackgroundInert(portalHost: HTMLElement): void {
  if (openDialogCount === 0) {
    for (const child of Array.from(document.body.children)) {
      if (child === portalHost || !(child instanceof HTMLElement)) continue;
      if (child.dataset.modalPortal === "true") continue;
      inertElements.push({
        element: child,
        prevInert: child.inert,
        prevAriaHidden: child.getAttribute("aria-hidden"),
      });
      child.inert = true;
      child.setAttribute("aria-hidden", "true");
    }
  }
  openDialogCount += 1;
}

function unlockBackgroundInert(): void {
  openDialogCount = Math.max(0, openDialogCount - 1);
  if (openDialogCount === 0) {
    while (inertElements.length > 0) {
      const entry = inertElements.pop();
      if (!entry) continue;
      entry.element.inert = entry.prevInert;
      if (entry.prevAriaHidden === null) {
        entry.element.removeAttribute("aria-hidden");
      } else {
        entry.element.setAttribute("aria-hidden", entry.prevAriaHidden);
      }
    }
  }
}

export interface ModalDialogProps {
  readonly ariaLabel: string;
  readonly role?: "dialog" | "alertdialog";
  readonly backdropClassName?: string;
  readonly disableEscape?: boolean;
  readonly onClose: () => void;
  readonly children: React.ReactNode;
}

/**
 * Accessible modal/drawer primitive that portals to document.body,
 * marks background content inert, moves focus on open, traps Tab/Shift+Tab,
 * handles Escape, and restores focus to the opener on close.
 */
export function ModalDialog({
  ariaLabel,
  role = "dialog",
  backdropClassName = "modal-backdrop",
  disableEscape = false,
  onClose,
  children,
}: ModalDialogProps): React.ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) {
      openerRef.current = active;
    }

    const host = containerRef.current;
    if (host) {
      lockBackgroundInert(host);
      const firstFocusable =
        host.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      if (firstFocusable) {
        firstFocusable.focus();
      } else {
        host.focus();
      }
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      const currentHost = containerRef.current;
      if (!currentHost) return;

      if (event.key === "Escape") {
        if (!disableEscape) {
          event.preventDefault();
          event.stopPropagation();
          onCloseRef.current();
        }
        return;
      }

      if (event.key === "Tab") {
        const focusables = Array.from(
          currentHost.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const focused = document.activeElement;

        if (!currentHost.contains(focused)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
          return;
        }

        if (event.shiftKey && focused === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && focused === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);

    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      unlockBackgroundInert();
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener && opener.isConnected) {
        opener.focus();
      }
    };
  }, [disableEscape]);

  return createPortal(
    <div
      ref={containerRef}
      data-modal-portal="true"
      className={backdropClassName}
      role={role}
      aria-modal="true"
      aria-label={ariaLabel}
      tabIndex={-1}
    >
      {children}
    </div>,
    document.body,
  );
}
