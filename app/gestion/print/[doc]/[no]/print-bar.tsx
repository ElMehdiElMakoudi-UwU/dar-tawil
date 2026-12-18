"use client";

import { useEffect } from "react";
import { printOnRoll } from "@/lib/gestion/roll-printer";

/**
 * Print and close buttons, hidden on paper. `auto` prints straight away (?print=1).
 * A ticket (`roll` set) goes to the roll printer's COM port when there is one.
 */
export function PrintBar({ auto, roll }: { auto: boolean; roll?: string }) {
  const print = async (ask: boolean) => {
    if (roll && (await printOnRoll(roll, ask))) return;
    // Wait for the web fonts, or the first print can come out in the fallback face.
    await document.fonts.ready;
    window.print();
  };
  useEffect(() => {
    if (auto) print(false);
  }, [auto]); // print once on load, not again when `print` is remade
  return (
    <nav className="p-bar">
      <button type="button" className="g-btn" onClick={() => print(true)}>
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
