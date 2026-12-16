import type React from "react";
import { useEffect, useRef, useState } from "react";

interface EntityKeyBadgeProps {
  readonly id: string;
  readonly stopPropagation?: boolean;
  readonly size?: "sm" | "md";
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback for sandboxed webviews.
    }
  }

  if (typeof document !== "undefined") {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    try {
      const ok = document.execCommand("copy");
      document.body.removeChild(textarea);
      return ok;
    } catch {
      document.body.removeChild(textarea);
      return false;
    }
  }

  return false;
}

export const EntityKeyBadge: React.FC<EntityKeyBadgeProps> = ({
  id,
  stopPropagation = true,
  size = "sm",
}) => {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = (e: React.MouseEvent<HTMLButtonElement>): void => {
    if (stopPropagation) {
      e.stopPropagation();
    }
    e.preventDefault();
    void copyTextToClipboard(id).then((ok) => {
      if (!ok) {
        return;
      }
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1400);
    });
  };

  return (
    <button
      type="button"
      className={`entity-key-badge ${size === "md" ? "entity-key-badge-md" : ""}${copied ? " copied" : ""}`}
      onClick={handleCopy}
      onDragStart={(e) => e.stopPropagation()}
      aria-label={copied ? `Copied ${id}` : `Copy ${id}`}
      title={copied ? `Copied ${id}` : `Click to copy ${id}`}
      data-testid={`entity-key-${id}`}
    >
      <span className="entity-key-text">{id}</span>
      {copied && <span className="entity-key-copied">Copied</span>}
    </button>
  );
};
