import type { Metadata } from "next";
import { requireAdmin } from "@/lib/gestion/auth";
import { parseMonth } from "@/lib/gestion/format";
import { getT } from "@/lib/gestion/lang";
import { getAuditLog } from "@/lib/gestion/queries";
import { Empty, MonthNav, PageHeader } from "../../../_components/ui";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).nav.audit };
}

export default async function AuditPage({ searchParams }: PageProps<"/gestion/admin/audit">) {
  await requireAdmin();
  const month = parseMonth((await searchParams).month);
  const [rows, t] = await Promise.all([getAuditLog(month), getT()]);

  // Codes stored in the log, shown in the reader's language where a label exists.
  const labels: Record<string, Record<string, string>> = {
    reason: t.adjust.reasons as Record<string, string>,
    account: t.cash.accounts,
    direction: { in: t.cash.in, out: t.cash.out },
    kind: t.payroll.kinds,
    role: t.roles,
  };
  const show = (key: string, v: unknown) =>
    v == null || v === "" ? "—" : typeof v === "boolean" ? (v ? t.audit.yes : t.audit.no) : (labels[key]?.[String(v)] ?? String(v));

  return (
    <>
      <PageHeader title={t.nav.audit} sub={t.audit.sub}>
        <MonthNav month={month} path="/gestion/admin/audit" />
      </PageHeader>
      {rows.length ? (
        <div className="g-table-wrap">
          <table className="g-table">
            <thead>
              <tr>
                <th>{t.audit.when}</th>
                <th>{t.audit.who}</th>
                <th>{t.audit.what}</th>
                <th>{t.audit.ref}</th>
                <th>{t.audit.detail}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap">{r.at}</td>
                  <td>{r.user ?? "—"}</td>
                  <td>{t.audit.actions[r.action] ?? r.action}</td>
                  <td>{r.ref ?? ""}</td>
                  <td className="text-sm">
                    {Object.entries(r.detail).map(([k, v]) => (
                      <div key={k}>
                        <span className="g-muted">{t.audit.fields[k] ?? k} : </span>
                        {Array.isArray(v) ? `${show(k, v[0])} → ${show(k, v[1])}` : show(k, v)}
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>{t.audit.empty}</Empty>
      )}
    </>
  );
}
