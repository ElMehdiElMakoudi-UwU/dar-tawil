import { mad, pct } from "@/lib/gestion/format";
import { getT } from "@/lib/gestion/lang";
import { Empty, Section } from "../../_components/ui";

/** Amount and share per label, with a one-colour bar for the share. */
export async function Breakdown({ title, rows }: { title: string; rows: { label: string; amount: number }[] }) {
  const t = await getT();
  const total = rows.reduce((s, r) => s + r.amount, 0);
  return (
    <Section title={title}>
      {rows.length ? (
        <ul className="g-card space-y-3">
          {rows.map((r) => {
            const share = total ? r.amount / total : 0;
            return (
              <li key={r.label} title={`${r.label}: ${mad(r.amount)} ${t.cur} (${pct(share)})`}>
                <div className="flex justify-between gap-2 text-sm">
                  <span>{r.label}</span>
                  <span className="tabular-nums">
                    {mad(r.amount)} <span className="g-muted text-xs">{pct(share)}</span>
                  </span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-[var(--color-brou-clair)]">
                  <div className="h-full rounded-full bg-[var(--color-or)]" style={{ width: `${share * 100}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <Empty>{t.common.nothingYet}</Empty>
      )}
    </Section>
  );
}
