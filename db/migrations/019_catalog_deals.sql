-- Quantity offers on a pack, counted over all its flavours together:
-- [{"qty": 2, "price": 250}, {"qty": 4, "price": 480}] makes two tablettes
-- 250 MAD instead of 260 and four 480 MAD. Edited in /gestion/admin/collections.

alter table catalog_packs add column deals jsonb not null default '[]';

-- The tablettes become one pack the visitor composes flavour by flavour,
-- like the macarons: each visible tablette becomes a flavour of the first
-- one, named after it ("Tablette KitKat" → "KitKat"), with its photos.
-- Skipped when the rubrique already holds a composed pack or a single one.
do $$
declare
  keep integer;
begin
  if (select count(*) from catalog_packs where category = 'tablettes' and visible) < 2
     or exists (select 1 from catalog_packs where category = 'tablettes' and composable) then
    return;
  end if;

  select id into keep from catalog_packs
  where category = 'tablettes' and visible
  order by featured desc, position, id limit 1;

  -- Flavour names from the pack names, plus the size when a pack had several.
  with src as (
    select v.id,
      row_number() over (order by p.featured desc, p.position, p.id, v.position, v.id) as pos,
      nullif(trim(regexp_replace(p.name_fr, '^\s*Tablettes?\s+', '', 'i')), '') as fr,
      nullif(trim(regexp_replace(p.name_en, '\s+(Chocolate\s+)?Bars?\s*$', '', 'i')), '') as en,
      nullif(trim(regexp_replace(p.name_ar, '^\s*(لوح|ألواح)\s+', '')), '') as ar,
      nullif(trim(v.label_fr), '') as lfr, nullif(trim(v.label_en), '') as len, nullif(trim(v.label_ar), '') as lar
    from catalog_variants v join catalog_packs p on p.id = v.pack_id
    where p.category = 'tablettes' and p.visible
  )
  update catalog_variants v set
    pack_id  = keep,
    position = src.pos,
    label_fr = concat_ws(' – ', src.fr, src.lfr),
    label_en = nullif(concat_ws(' – ', src.en, src.len), ''),
    label_ar = nullif(concat_ws(' – ', src.ar, src.lar), '')
  from src where v.id = src.id;

  delete from catalog_packs p
  where p.category = 'tablettes' and p.visible and p.id <> keep;

  update catalog_packs set
    composable     = true,
    deals          = '[{"qty": 2, "price": 250}, {"qty": 4, "price": 480}]',
    name_fr        = 'Tablette',
    name_en        = 'Chocolate bar',
    name_ar        = 'لوح شوكولاتة',
    description_fr = 'Du chocolat au lait généreusement garni. Faites défiler les photos pour choisir votre parfum.',
    description_en = 'Generously filled milk chocolate. Swipe through the photos to choose your flavour.',
    description_ar = 'شوكولاتة بالحليب محشوّة بسخاء. مرّروا الصور لاختيار النكهة.'
  where id = keep;
end $$;
