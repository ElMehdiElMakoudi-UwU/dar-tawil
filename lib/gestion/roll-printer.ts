/*
 * Prints a ticket straight to the roll printer's COM port (the RPP200 over
 * Bluetooth) with Web Serial, Chrome and Edge only: no print dialog, and the
 * paper stops at the end of the ticket. The port is chosen once in the
 * browser's picker; it remembers it for the site. Everything else falls back
 * to the browser's own print.
 */

// shortcut: hand-written Web Serial types, not in TypeScript's DOM lib; use @types/w3c-web-serial if more is needed.
type Port = { open(o: { baudRate: number }): Promise<void>; close(): Promise<void>; writable: WritableStream<Uint8Array> | null };
type Serial = { getPorts(): Promise<Port[]>; requestPort(): Promise<Port> };
const serial = () => (globalThis.navigator as Navigator & { serial?: Serial } | undefined)?.serial;

// Opened per ticket and closed after: a port open in one tab (the till) would block every other tab.
// The close waits: Windows reports a Bluetooth write done long before the printer has it all,
// and closing then drops the rest (the ticket stopped after its first line). Calibrated on the RPP200.
let closing: Promise<void> = Promise.resolve();
const settle = (bytes: number) => 2000 + bytes * 5;

async function write(port: Port, bytes: Uint8Array) {
  await closing; // the previous ticket's port, still draining
  await port.open({ baudRate: 9600 }); // ignored over Bluetooth, needed by a cable
  const w = port.writable!.getWriter();
  try {
    await w.write(bytes);
    await w.close();
  } catch (e) {
    await w.abort().catch(() => {});
    w.releaseLock();
    await port.close().catch(() => {});
    throw e;
  }
  w.releaseLock();
  closing = new Promise<void>((r) => setTimeout(r, settle(bytes.length))).then(() => port.close().catch(() => {}));
}

/**
 * True once printed on the roll. False when there is no port to use: no Web
 * Serial, none chosen yet and `ask` off (asking needs a click), the picker
 * cancelled, or the printer unreachable. The caller then prints the usual way.
 */
export async function printOnRoll(bytesUrl: string, ask: boolean): Promise<boolean> {
  const s = serial();
  if (!s) return false;
  try {
    // Picked before the fetch: the picker only opens close to the click.
    const port = (await s.getPorts())[0] ?? (ask ? await s.requestPort() : null);
    if (!port) return false;
    const res = await fetch(bytesUrl);
    if (!res.ok) throw new Error(`ticket ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    await write(port, bytes);
    return true;
  } catch (e) {
    console.error("Roll printer:", e);
    // On a click, say why before the browser print shows up; a cancelled picker needs no word.
    if (ask && !(e instanceof DOMException && e.name === "NotFoundError")) {
      alert(`Imprimante ticket (port COM) : ${e instanceof Error ? e.message : e}\nImpression par le navigateur à la place.`);
    }
    return false;
  }
}

export const ticketBytesUrl = (no: string, given?: number | null) =>
  `/gestion/print/receipt/${encodeURIComponent(no)}/escpos${given ? `?given=${given}` : ""}`;
