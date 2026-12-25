begin;

-- Node-RED truyền người dùng từ phiên và kiểm tra quyền trên đúng hộp.
create or replace function public.pillbox_monitor(p_user_id bigint, p_pillbox_id bigint)
returns jsonb
language plpgsql stable security invoker set search_path = '' as $fn$
declare
    v_now timestamptz := statement_timestamp();
    v_day date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
begin
    if not exists (select 1 from public.pillboxes where id=p_pillbox_id and user_id=p_user_id) then
        raise exception 'Không có quyền truy cập hộp thuốc' using errcode='42501';
    end if;

    return (
        with recent_doses as (
            select h.id, h.schedule_name, h.scheduled_at, h.alarm_at, h.opened_at, h.delay_minutes,
                   h.status, h.temperature_c, h.humidity_pct, sms.status as sms_status
            from public.pillbox_history h
            left join lateral (
                select n.status
                from public.notification_logs n
                join public.medication_logs m on m.id=n.medication_log_id and m.pillbox_id=n.pillbox_id
                where n.pillbox_id=h.pillbox_id and m.scheduled_at=h.scheduled_at
                order by n.requested_at desc limit 1
            ) sms on true
            where h.pillbox_id=p_pillbox_id
              and h.scheduled_at >= ((v_day - 6)::timestamp at time zone 'Asia/Ho_Chi_Minh')
            order by h.alarm_at desc, h.id desc limit 30
        ), sampled as (
            select distinct on (bucket) measured_at, temperature_c, humidity_pct
            from (
                select measured_at, temperature_c, humidity_pct,
                       date_bin(interval '5 minutes', measured_at, '2000-01-01 00:00:00+00'::timestamptz) as bucket
                from public.temperature_logs
                where pillbox_id=p_pillbox_id and measured_at between v_now - interval '24 hours' and v_now
            ) t
            order by bucket, measured_at desc
        )
        select jsonb_build_object(
            'device_id', (select device_id from public.pillboxes where id=p_pillbox_id),
            'now', v_now,
            'today', v_day,
            'settings', (select to_jsonb(c) from public.pillbox_settings c where c.pillbox_id=p_pillbox_id),
            'history', coalesce((select jsonb_agg(to_jsonb(d) order by d.alarm_at desc, d.id desc) from recent_doses d), '[]'::jsonb),
            'temperatures', coalesce((select jsonb_agg(to_jsonb(t) order by t.measured_at) from sampled t), '[]'::jsonb),
            'daily', coalesce((
                select jsonb_agg(to_jsonb(s) - 'user_id' - 'pillbox_id' order by s.local_date)
                from public.pillbox_daily_stats s
                where s.pillbox_id=p_pillbox_id and s.local_date between v_day - 6 and v_day
            ), '[]'::jsonb),
            'active', (
                select jsonb_build_object('alarm_at', m.alarm_at, 'schedule_name', m.schedule_name,
                    'expires_at', m.alarm_at + make_interval(mins => m.response_window_minutes))
                from public.medication_logs m
                where m.pillbox_id=p_pillbox_id and m.opened_at is null and m.missed_at is null
                  and m.alarm_at + make_interval(mins => m.response_window_minutes) >= v_now
                order by m.alarm_at desc, m.id desc limit 1
            )
        )
    );
end;
$fn$;

-- Chỉ backend gọi sau khi nhận heartbeat hợp lệ từ mã thiết bị trên broker.
create or replace function public.pillbox_device_config(p_device_id text)
returns table(temperature_threshold numeric, response_window_minutes integer)
language sql stable security invoker set search_path = '' as $fn$
    select c.temperature_threshold, c.response_window_minutes
    from public.pillbox_settings c join public.pillboxes b on b.id=c.pillbox_id
    where b.device_id=p_device_id;
$fn$;

revoke all on function public.pillbox_monitor(bigint,bigint), public.pillbox_device_config(text)
    from public, anon, authenticated;
grant execute on function public.pillbox_monitor(bigint,bigint), public.pillbox_device_config(text)
    to service_role;

notify pgrst, 'reload schema';
commit;
