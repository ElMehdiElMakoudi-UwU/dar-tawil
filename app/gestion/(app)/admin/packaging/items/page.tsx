import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/gestion/auth";
import { mad } from "@/lib/gestion/format";
import { getT } from "@/lib/gestion/lang";
import type { PackagingItem } from "@/lib/gestion/packaging";
import { getPackagingItems } from "@/lib/gestion/queries";
import { deletePackagingItem, savePackagingItem } from "../../../../actions";
import { ActionButton, ActionForm, Submit } from "../../../../_components/forms";
import { Empty, Field, PageHeader, Section } from "../../../../_components/ui";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).packaging.itemsTitle };
}

/** The packaging items followed each month (bags, boxes, ribbons…) and their unit cost. */
export default async function PackagingItemsPage() {
  await requireAdmin();
  const [items, t] = await Promise.all([getPackagingItems(), getT()]);

  return (
    <>
      <PageHeader title={t.packaging.itemsTitle} sub={t.packaging.itemsSub}>
        <Link href="/gestion/admin/packaging" className="g-btn g-btn-sm">
          {t.packaging.backToMonth}
        </Link>
      </PageHeader>

      <Section title={t.packaging.itemsTitle}>
        {items.length ? (
          <div className="space-y-2">
            {items.map((i) => (
              <details key={i.id} className="g-card py-3">
                <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-2">
                  <span className={i.active ? "font-medium" : "g-muted"}>
                    {i.name}
                    {!i.active && <span className="g-badge g-badge-muted ms-2">{t.packaging.off}</span>}
                    {i.notes && <span className="g-muted font-normal"> · {i.notes}</span>}
                  </span>
                  <span className="g-muted text-sm tabular-nums">
                    <bdi dir="ltr">{mad(i.unit_cost)}</bdi> / {i.unit}
                  </span>
                </summary>
                <ActionForm action={savePackagingItem} keep className="mt-4">
                  <ItemFields item={i} />
                  <div className="mt-4">
                    <Submit>{t.common.save}</Submit>
                  </div>
                </ActionForm>
                <div className="mt-3 text-end">
                  <ActionButton action={deletePackagingItem} fields={{ id: i.id }} confirm={t.packaging.confirmDeleteItem} className="g-link-danger">
                    {t.common.delete}
                  </ActionButton>
                </div>
              </details>
            ))}
          </div>
        ) : (
          <Empty>{t.packaging.emptyItems}</Empty>
        )}

        <ActionForm action={savePackagingItem} className="g-card mt-4">
          <h3 className="mb-3 font-medium">{t.packaging.addItem}</h3>
          <ItemFields />
          <div className="mt-4">
            <Submit>{t.common.add}</Submit>
          </div>
        </ActionForm>
      </Section>
    </>
  );
}

async function ItemFields({ item }: { item?: PackagingItem }) {
  const t = await getT();
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {item && <input type="hidden" name="id" value={item.id} />}
      <Field label={t.common.name}>
        <input className="g-input" name="name" defaultValue={item?.name} required placeholder={t.packaging.namePh} />
      </Field>
      <Field label={t.packaging.unit}>
        <input className="g-input" name="unit" defaultValue={item?.unit ?? t.packaging.defaultUnit} placeholder={t.packaging.unitPh} />
      </Field>
      <Field label={t.packaging.unitCostMad}>
        <input className="g-input" name="unit_cost" inputMode="decimal" defaultValue={item?.unit_cost ?? ""} required />
      </Field>
      <Field label={t.common.notes}>
        <input className="g-input" name="notes" defaultValue={item?.notes ?? ""} />
      </Field>
      {item && (
        <label className="flex items-center gap-2 sm:col-span-2">
          <input type="checkbox" name="active" defaultChecked={item.active} className="size-4 accent-[var(--color-accent)]" />
          {t.packaging.stillActive}
        </label>
      )}
    </div>
  );
}
