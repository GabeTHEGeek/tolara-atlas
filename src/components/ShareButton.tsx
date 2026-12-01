import { useEffect, useRef, useState } from "react";
import { shareTargets } from "../share.js";

/**
 * Share a role or page by its public link (src/share.ts). On a phone it
 * opens the system share sheet; elsewhere a small menu with Copy link,
 * LinkedIn, X and Email. `compact` is the icon-only button for job rows.
 */
export default function ShareButton({ url, text, compact = false }: { url: string; text: string; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const onClick = () => {
    if (typeof navigator.share === "function" && window.matchMedia("(pointer: coarse)").matches) {
      navigator.share({ title: text, url }).catch(() => {});
      return;
    }
    setOpen((o) => !o);
  };

  const copy = () => {
    const done = () => {
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
        setOpen(false);
      }, 1200);
    };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(url).then(done, () => window.prompt("Copy this link:", url));
    else window.prompt("Copy this link:", url);
  };

  const t = shareTargets(url, text);
  return (
    <span className={`share-menu${compact ? " is-compact" : ""}`} ref={ref}>
      <button
        type="button"
        className={compact ? "share-icon-button" : "btn btn-secondary"}
        onClick={onClick}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={compact ? `Share ${text}` : undefined}
        title={compact ? "Share this role" : undefined}
      >
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v13" />
        </svg>
        {!compact && <span>Share</span>}
      </button>
      {open && (
        <span className="share-popover" role="menu">
          <button type="button" role="menuitem" onClick={copy}>
            {copied ? "Link copied ✓" : "Copy link"}
          </button>
          <a role="menuitem" href={t.linkedin} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}>
            LinkedIn
          </a>
          <a role="menuitem" href={t.x} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}>
            X
          </a>
          <a role="menuitem" href={t.email} onClick={() => setOpen(false)}>
            Email
          </a>
        </span>
      )}
    </span>
  );
}
