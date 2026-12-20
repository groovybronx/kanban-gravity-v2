import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ModalDialog } from "../../src/ui/components/ModalDialog.js";

describe("ModalDialog — focus-trap stability & nested stack (P0-3)", () => {
  it("preserves openerRef when disableEscape toggles during submit without stealing focus", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    function Harness() {
      const [open, setOpen] = useState(false);
      const [busy, setBusy] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            Open Dialog
          </button>
          {open ? (
            <ModalDialog
              ariaLabel="Test modal"
              disableEscape={busy}
              onClose={() => {
                onClose();
                setOpen(false);
              }}
            >
              <button type="button" onClick={() => setBusy((b) => !b)}>
                Toggle Busy
              </button>
              <button type="button" onClick={() => setOpen(false)}>
                Close Modal
              </button>
            </ModalDialog>
          ) : null}
        </div>
      );
    }

    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open Dialog" });
    opener.focus();
    await user.click(opener);

    const toggleBtn = screen.getByRole("button", { name: "Toggle Busy" });
    const closeBtn = screen.getByRole("button", { name: "Close Modal" });
    closeBtn.focus();

    // Toggling disableEscape must NOT unmount/remount the focus trap or lose openerRef
    await user.click(toggleBtn);
    expect(document.activeElement).toBe(toggleBtn);

    // Escape is blocked while busy=true
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    // Re-enable Escape and confirm it closes and restores focus to opener
    await user.click(toggleBtn);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
  });

  it("lets only the topmost nested ModalDialog handle Escape and keeps initial focus on the inner dialog", () => {
    const onOuterClose = vi.fn();
    const onInnerClose = vi.fn();

    render(
      <ModalDialog ariaLabel="Outer drawer" onClose={onOuterClose}>
        <button type="button">Outer button</button>
        <ModalDialog
          ariaLabel="Inner confirmation"
          role="alertdialog"
          onClose={onInnerClose}
        >
          <button type="button">Inner button</button>
        </ModalDialog>
      </ModalDialog>,
    );

    const innerButton = screen.getByRole("button", { name: "Inner button" });
    expect(document.activeElement).toBe(innerButton);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onInnerClose).toHaveBeenCalledTimes(1);
    expect(onOuterClose).not.toHaveBeenCalled();
  });

  it("lets a newer top-level sibling ModalDialog receive focus and handle Escape/Tab over an older nested dialog", async () => {
    const user = userEvent.setup();
    const onOuterClose = vi.fn();
    const onInnerClose = vi.fn();
    const onNewSiblingClose = vi.fn();

    function Harness() {
      const [showSibling, setShowSibling] = useState(false);
      return (
        <div>
          <ModalDialog ariaLabel="Outer drawer" onClose={onOuterClose}>
            <button type="button">Outer button</button>
            <ModalDialog
              ariaLabel="Inner confirmation"
              role="alertdialog"
              onClose={onInnerClose}
            >
              <button type="button" onClick={() => setShowSibling(true)}>
                Open New Sibling
              </button>
            </ModalDialog>
          </ModalDialog>
          {showSibling ? (
            <ModalDialog
              ariaLabel="Newest sibling dialog"
              onClose={onNewSiblingClose}
            >
              <button type="button">Sibling first</button>
              <button type="button">Sibling last</button>
            </ModalDialog>
          ) : null}
        </div>
      );
    }

    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open New Sibling" }));

    const siblingFirst = screen.getByRole("button", { name: "Sibling first" });
    const siblingLast = screen.getByRole("button", { name: "Sibling last" });
    expect(document.activeElement).toBe(siblingFirst);

    // Tab wraps within the newer sibling dialog, not intercepted by the older nested dialog
    await user.tab();
    expect(document.activeElement).toBe(siblingLast);
    await user.tab();
    expect(document.activeElement).toBe(siblingFirst);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onNewSiblingClose).toHaveBeenCalledTimes(1);
    expect(onInnerClose).not.toHaveBeenCalled();
    expect(onOuterClose).not.toHaveBeenCalled();
  });
});
