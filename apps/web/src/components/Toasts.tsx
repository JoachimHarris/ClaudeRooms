// Lightweight transient notifications. Follows the same event pattern as
// openHelp: anything can call toast(); one <Toasts/> at the app root renders
// the stack and auto-dismisses. For positive/transient feedback only — the
// loud inline .notice stays for persistent errors. Content is text nodes.

import { useEffect, useState } from "react";

export type ToastKind = "info" | "success";
const TOAST_EVENT = "clauderooms:toast";

export function toast(message: string, kind: ToastKind = "success"): void {
  document.dispatchEvent(new CustomEvent(TOAST_EVENT, { detail: { message, kind } }));
}

interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

export function Toasts() {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    let seq = 0;
    const onToast = (event: Event) => {
      const detail = (event as CustomEvent<{ message: string; kind: ToastKind }>).detail;
      if (!detail?.message) return;
      seq += 1;
      const id = seq;
      setItems((xs) => [...xs, { id, message: detail.message, kind: detail.kind }]);
      window.setTimeout(() => {
        setItems((xs) => xs.filter((x) => x.id !== id));
      }, 3400);
    };
    document.addEventListener(TOAST_EVENT, onToast);
    return () => document.removeEventListener(TOAST_EVENT, onToast);
  }, []);

  if (items.length === 0) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span className="toast-dot" aria-hidden="true" />
          {t.message}
        </div>
      ))}
    </div>
  );
}
