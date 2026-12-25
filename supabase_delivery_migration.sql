-- WhatsApp-style delivery acknowledgements:
-- marks every incoming message as delivered when the recipient's app/device is
-- online, even before they open the specific chat. Read (blue) receipts are
-- still set only when the recipient actually opens the conversation.

create or replace function public.mark_all_messages_delivered()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  update public.messages
     set status = 'delivered'
   where receiver_id = v_uid
     and status = 'sent';

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.mark_all_messages_delivered() from public, anon;
grant execute on function public.mark_all_messages_delivered() to authenticated;
