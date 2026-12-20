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

  it("lets only the topmost nested ModalDialog handle Escape", () => {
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

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onInnerClose).toHaveBeenCalledTimes(1);
    expect(onOuterClose).not.toHaveBeenCalled();
  });
});
