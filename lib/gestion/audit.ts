import "server-only";
import type { Sql, TransactionSql } from "postgres";

export const auditActions = [
  "sale_backdated", "sale_edited", "sale_line_deleted", "sale_deleted", "sale_unpaid", "return_created", "order_deleted",
  "product_changed", "stock_adjusted", "adjustment_deleted", "customer_deleted",
  "purchase_deleted", "purchase_paid", "expense_deleted", "payroll_deleted",
  "movement_deleted", "count_changed", "till_expense_deleted", "control_deleted", "bilan_deleted", "user_changed", "customer_discounts_changed",
  "sale_discounted",
] as const;
export type AuditAction = (typeof auditActions)[number];

/** A value, or [before, after] for one that changed. */
export type AuditDetail = Record<string, string | number | boolean | null | [unknown, unknown]>;

/** Records one entry; inside the action's transaction when it has one, so both land or neither. */
export async function audit(db: Sql<any> | TransactionSql<any>, userId: number, action: AuditAction, ref: string | number | null, detail: AuditDetail = {}) {
  await db`insert into audit_log (user_id, action, ref, detail) values (${userId}, ${action}, ${ref == null ? null : String(ref)}, ${db.json(detail as never)})`;
}

/** Only the keys whose value changed, as [before, after]. */
export function changes<T extends Record<string, unknown>>(before: T, after: T): AuditDetail {
  const out: AuditDetail = {};
  for (const k of Object.keys(after)) if (before[k] !== after[k]) out[k] = [before[k], after[k]];
  return out;
}
