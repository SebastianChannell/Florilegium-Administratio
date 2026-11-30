-- Additive, transaction-safe update routine for Administratio.
-- All operations are performed atomically in one PostgreSQL function call.
-- SECURITY INVOKER: no privilege escalation. Only the service_role may execute.
-- Requires existing public.books, authors, classifications, and junction tables.
create or replace function public.admin_save_librarium_book(
  p_book_id uuid,
  p_expected_updated_at timestamptz,
  p_book jsonb,
  p_author_ids uuid[],
  p_classification_ids uuid[]
) returns public.books
language plpgsql
security invoker
set search_path = ''
as $$
declare
  result_row public.books%rowtype;
begin
  if p_book is null or jsonb_typeof(p_book) <> 'object'
    or nullif(btrim(p_book->>'title'), '') is null
    or p_book->>'status' not in ('Draft', 'Published') then
    raise exception 'Invalid book fields' using errcode = '22023';
  end if;
  if p_author_ids is null or p_classification_ids is null then
    raise exception 'Linked record arrays are required' using errcode = '22023';
  end if;
  if (select count(*) from unnest(p_author_ids) as x(author_id)) <> (select count(distinct author_id) from unnest(p_author_ids) as x(author_id))
     or (select count(*) from unnest(p_classification_ids) as x(classification_id)) <> (select count(distinct classification_id) from unnest(p_classification_ids) as x(classification_id)) then
    raise exception 'Duplicate linked IDs' using errcode = '22023';
  end if;

  update public.books b
  set
    title = btrim(p_book->>'title'),
    status = p_book->>'status',
    subjects = coalesce(array(select jsonb_array_elements_text(coalesce(p_book->'subjects','[]'::jsonb))),array[]::text[]),
    language = p_book->>'language',
    original_language = p_book->>'original_language',
    edition_year = p_book->>'edition_year',
    publisher = p_book->>'publisher',
    source = p_book->>'source',
    date_added = nullif(p_book->>'date_added','')::date,
    pages = nullif(p_book->>'pages','')::integer,
    cover_url = p_book->>'cover_url',
    cover_page = nullif(p_book->>'cover_page','')::integer,
    pdf_available = nullif(p_book->>'pdf_available','')::boolean,
    searchable_text = nullif(p_book->>'searchable_text','')::boolean,
    ocr = nullif(p_book->>'ocr','')::boolean,
    notes = p_book->>'notes',
    updated_at = clock_timestamp()
  where b.id = p_book_id and b.updated_at = p_expected_updated_at
  returning * into result_row;
  if not found then
    raise exception 'conflict: book not found or version changed' using errcode = 'P0001';
  end if;

  delete from public.book_authors where book_id=p_book_id;
  insert into public.book_authors (book_id,author_id,sort_order)
  select p_book_id,x.author_id,(x.ordinality-1)::integer
  from unnest(p_author_ids) with ordinality as x(author_id,ordinality);

  delete from public.book_classifications where book_id=p_book_id;
  insert into public.book_classifications (book_id,classification_id,sort_order)
  select p_book_id,x.classification_id,(x.ordinality-1)::integer
  from unnest(p_classification_ids) with ordinality as x(classification_id,ordinality);

  return result_row;
end;
$$;

revoke all on function public.admin_save_librarium_book(uuid,timestamptz,jsonb,uuid[],uuid[]) from public, anon, authenticated;
grant execute on function public.admin_save_librarium_book(uuid,timestamptz,jsonb,uuid[],uuid[]) to service_role;
