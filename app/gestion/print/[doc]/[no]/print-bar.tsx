"use client";

import { useEffect } from "react";

/** Print and close buttons, hidden on paper. `auto` opens the print dialog straight away (?print=1). */
export function PrintBar({ auto }: { auto: boolean }) {
  useEffect(() => {
    if (!auto) return;
    // Wait for the web fonts, or the first print can come out in the fallback face.
    let gone = false;
    document.fonts.ready.then(() => !gone && window.print());
    return () => {
      gone = true;
    };
  }, [auto]);
  return (
    <nav className="p-bar">
      <button type="button" className="g-btn" onClick={() => window.print()}>
        Imprimer
      </button>
      <button type="button" className="g-btn g-btn-ghost" onClick={() => window.close()}>
        Fermer
      </button>
    </nav>
  );
}

/**
 * A ticket goes on a 58 mm roll (48 mm printable): the page is made exactly as long as the
 * ticket, so the printer cuts right under it instead of feeding a blank A4's
 * worth of paper. Measured again just before printing, in case fonts or
 * anything else changed its height.
 */
export function ReceiptPage() {
  useEffect(() => {
    const style = document.createElement("style");
    document.head.appendChild(style);
    const fit = () => {
      const sheet = document.querySelector<HTMLElement>(".p-receipt .p-sheet");
      if (!sheet) return;
      const mm = Math.ceil((sheet.getBoundingClientRect().height * 25.4) / 96) + 4;
      style.textContent = `@page receipt { size: 48mm ${mm}mm; margin: 0; }`;
    };
    fit();
    document.fonts.ready.then(fit);
    window.addEventListener("beforeprint", fit);
    return () => {
      window.removeEventListener("beforeprint", fit);
      style.remove();
    };
  }, []);
  return null;
}
