begin;

-- 1. Cài trên project mới. Nếu bảng đã tồn tại, giao dịch dừng và giữ dữ liệu.
create schema if not exists public;
grant usage on schema public to anon, authenticated;
grant all on schema public to postgres, service_role;

-- Bản cài mới cần pgcrypto cho SHA-256 và bcrypt. Supabase đặt ở extensions.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
grant usage on schema extensions to service_role;

-- 2. Tài khoản, thiết bị và lịch uống thuốc.
create table public.users (
    id bigint generated always as identity primary key,
    username varchar(50) not null unique check (btrim(username) <> ''),
    password_hash text not null check (btrim(password_hash) <> ''),
    full_name varchar(100) not null check (btrim(full_name) <> ''),
    phone_number varchar(12) check (phone_number ~ '^[+]84[35789][0-9]{8}$'),
    created_at timestamptz not null default now()
);

create table public.pillboxes (
    id bigint generated always as identity primary key,
    user_id bigint not null references public.users(id) on delete restrict,
    name varchar(100) not null check (btrim(name) <> ''),
    device_id varchar(100) not null unique check (device_id ~ '^[A-Za-z0-9_-]+$'),
    created_at timestamptz not null default now()
);
create index pillboxes_owner_idx on public.pillboxes(user_id);

create table public.pillbox_settings (
    pillbox_id bigint primary key references public.pillboxes(id) on delete cascade,
    temperature_threshold numeric(5,2) not null default 35.00 check (temperature_threshold between -273.15 and 125),
    on_time_minutes integer not null default 10 check (on_time_minutes > 0),
    response_window_minutes integer not null default 15 check (response_window_minutes > on_time_minutes)
);
alter table public.pillbox_settings enable row level security;
revoke all on public.pillbox_settings from public, anon, authenticated;
grant select, insert, update on public.pillbox_settings to service_role;

create function public.init_box_settings() returns trigger
language plpgsql security invoker set search_path = '' as $fn$
begin
    insert into public.pillbox_settings(pillbox_id) values(new.id);
    return new;
end;
$fn$;
revoke all on function public.init_box_settings() from public, anon, authenticated;
create trigger init_settings after insert on public.pillboxes
for each row execute function public.init_box_settings();

-- Không gửi thông số để đọc. Khi lưu, cập nhật cả ba trong một lần.
create function public.pillbox_config(p_user_id bigint, p_pillbox_id bigint,
    p_temperature numeric default null, p_on_time integer default null, p_window integer default null)
returns setof public.pillbox_settings
language plpgsql security invoker set search_path = '' as $fn$
begin
    perform 1 from public.pillboxes where id=p_pillbox_id and user_id=p_user_id for share;
    if not found then raise exception 'Không có quyền truy cập hộp thuốc' using errcode='42501'; end if;
    if num_nonnulls(p_temperature,p_on_time,p_window) > 0 then
        update public.pillbox_settings set temperature_threshold=p_temperature,
            on_time_minutes=p_on_time, response_window_minutes=p_window
        where pillbox_id=p_pillbox_id;
    end if;
    return query select * from public.pillbox_settings where pillbox_id=p_pillbox_id;
end;
$fn$;
revoke all on function public.pillbox_config(bigint,bigint,numeric,integer,integer) from public, anon, authenticated;
grant execute on function public.pillbox_config(bigint,bigint,numeric,integer,integer) to service_role;

create table public.medication_schedules (
    id bigint generated always as identity primary key,
    pillbox_id bigint not null references public.pillboxes(id) on delete restrict,
    name varchar(100) not null check (btrim(name) <> ''),
    scheduled_time time not null check (scheduled_time < time '24:00' and extract(second from scheduled_time) = 0),
    created_at timestamptz not null default now(),
    unique (pillbox_id, id)
);
create index schedules_box_time_idx on public.medication_schedules(pillbox_id, scheduled_time, id); --dùng cho pillbox_sync()
create index schedules_due_idx on public.medication_schedules(scheduled_time, pillbox_id); --dùng cho pillbox_due()

-- 3. Dữ liệu từ thiết bị.
create table public.temperature_logs (
    id bigint generated always as identity primary key,
    pillbox_id bigint not null references public.pillboxes(id) on delete restrict,
    measured_at timestamptz not null default now() check (isfinite(measured_at)),
    temperature_c numeric not null check (temperature_c between -273.15 and 125),
    humidity_pct numeric check (humidity_pct between 0 and 100),
    threshold_at_measurement numeric(5,2) not null,
    over_threshold boolean generated always as (temperature_c > threshold_at_measurement) stored,
    received_at timestamptz not null default now(),
    unique (pillbox_id, measured_at)
);

-- 4. Một dòng cho một lần đến hạn của một cữ.
create table public.medication_logs (
    id bigint generated always as identity primary key,
    pillbox_id bigint not null references public.pillboxes(id) on delete restrict,
    schedule_id bigint,
    schedule_name varchar(100) not null check (btrim(schedule_name) <> ''),
    scheduled_at timestamptz not null check (isfinite(scheduled_at)),
    -- Mốc phần mềm bắt đầu nhắc. ESP32 hiện chưa gửi xác nhận còi vật lý.
    alarm_at timestamptz not null check (isfinite(alarm_at) and alarm_at >= scheduled_at),
    -- Giữ nguyên quy tắc tính trạng thái tại lúc nhắc.
    on_time_minutes integer not null check (on_time_minutes > 0),
    response_window_minutes integer not null check (response_window_minutes > on_time_minutes),
    opened_at timestamptz,
    missed_at timestamptz,
    created_at timestamptz not null default now(),
    -- Không làm tròn trước khi so sánh. Chưa có phản hồi thì độ trễ là NULL.
    delay_minutes numeric generated always as
        (extract(epoch from (opened_at - alarm_at)) / 60) stored,
    status text generated always as (case
        when missed_at is not null then 'missed'
        when opened_at is null then 'pending'
        when opened_at - alarm_at < make_interval(mins => on_time_minutes) then 'on_time'
        else 'late' end) stored,
    foreign key (pillbox_id, schedule_id) references public.medication_schedules(pillbox_id, id)
        on delete set null (schedule_id),
    check (opened_at is null or (missed_at is null and opened_at >= alarm_at
        and opened_at <= alarm_at + make_interval(mins => response_window_minutes))),
    check (missed_at is null or (isfinite(missed_at) and missed_at >= alarm_at + make_interval(mins => response_window_minutes))),
    unique (pillbox_id, schedule_id, scheduled_at),
    unique (pillbox_id, id)
);
create index medication_logs_box_time_idx on public.medication_logs(pillbox_id, alarm_at desc);
create index medication_logs_pending_idx on public.medication_logs(alarm_at)
    where opened_at is null and missed_at is null;

-- NC6: một lần gửi SMS cho một nhóm cữ trùng giờ hoặc một lần thử thủ công.
create table public.notification_logs (
    id bigint generated always as identity primary key,
    pillbox_id bigint not null references public.pillboxes(id) on delete restrict,
    medication_log_id bigint,
    status text not null check (status in ('queued','pending','accepted','failed','unknown')),
    requested_at timestamptz not null default now(),
    recipient varchar(12) not null check (recipient ~ '^[+]84[35789][0-9]{8}$'),
    dispatched_at timestamptz,
    provider_message_id text,
    error_message text,
    foreign key (pillbox_id, medication_log_id) references public.medication_logs(pillbox_id, id)
);
create unique index notification_once_idx on public.notification_logs(medication_log_id)
    where medication_log_id is not null;
create index notification_logs_box_time_idx on public.notification_logs(pillbox_id, requested_at desc);

-- 5. Quyền truy cập. Các truy vấn từ Dashboard đi qua Node-RED kiểm tra phiên.
-- Khóa service_role chỉ nằm ở backend. Không cấp cho ESP32 hoặc frontend.
alter table public.users enable row level security;
alter table public.pillboxes enable row level security;
alter table public.medication_schedules enable row level security;
alter table public.temperature_logs enable row level security;
alter table public.medication_logs enable row level security;
alter table public.notification_logs enable row level security;
revoke all on public.users, public.pillboxes, public.medication_schedules, public.temperature_logs,
    public.medication_logs, public.notification_logs from public, anon, authenticated;
grant select, insert, update, delete on public.users, public.pillboxes, public.medication_schedules to service_role;
grant select, insert on public.temperature_logs to service_role;
grant select, insert, update on public.medication_logs, public.notification_logs to service_role;
grant usage on sequence public.users_id_seq, public.pillboxes_id_seq, public.medication_schedules_id_seq,
    public.temperature_logs_id_seq, public.medication_logs_id_seq,
    public.notification_logs_id_seq to service_role;

-- 6. Các hàm backend.

-- Đọc hoặc cập nhật lịch. Trả về danh sách cữ hiện tại.
-- JSON chỉ là định dạng truyền dữ liệu giữa Node-RED và PostgreSQL.
create function public.pillbox_sync(p_user_id bigint, p_pillbox_id bigint, p_rows jsonb default null, p_before jsonb default null)
returns setof public.medication_schedules
language plpgsql security invoker set search_path = '' as $fn$
declare current_rows jsonb;
begin
  -- Kiểm tra quyền sở hữu trước khi đọc hoặc ghi. Chỉ khóa hộp đang chọn.
  perform 1 from public.pillboxes
    where id=p_pillbox_id and user_id=p_user_id for update;
  if not found then
    raise exception 'Không có quyền truy cập hộp thuốc' using errcode='42501';
  end if;
  -- Khi truyền danh sách, cập nhật lịch. Khi không truyền, chỉ trả lịch hiện tại.
  if p_rows is not null then
    -- Từ chối bản nháp cũ nếu lịch đã thay đổi trên thiết bị khác.
    select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'time',to_char(scheduled_time,'HH24:MI'))
      order by scheduled_time,id),'[]'::jsonb) into current_rows from public.medication_schedules
      where pillbox_id=p_pillbox_id;
    if current_rows is distinct from p_before then raise exception 'Lịch đã thay đổi'; end if;
    if jsonb_typeof(p_rows) <> 'array' then raise exception 'Lịch không hợp lệ'; end if;
    -- Chỉ chấp nhận mã cữ có thật và không lặp lại trong danh sách.
    if exists(select 1 from jsonb_array_elements(p_rows) a(d)
      left join public.medication_schedules m on m.pillbox_id=p_pillbox_id and m.id=(d->>'id')::bigint
      where d->>'id' is not null group by m.id having m.id is null or count(*)>1)
    then raise exception 'Mã cữ không hợp lệ'; end if;
    -- Cữ bị bỏ khỏi danh sách sẽ bị xóa. Mảng rỗng chỉ xóa lịch của hộp đang chọn.
    delete from public.medication_schedules m where m.pillbox_id=p_pillbox_id and not exists
      (select 1 from jsonb_array_elements(p_rows) a(d) where (d->>'id')::bigint=m.id);
    -- Giữ nguyên id và ngày tạo khi sửa cữ.
    update public.medication_schedules m set name=d->>'name',
      scheduled_time=(d->>'time')::time
      from jsonb_array_elements(p_rows) a(d) where m.pillbox_id=p_pillbox_id and m.id=(d->>'id')::bigint;
    -- PostgreSQL tự cấp mã cho cữ mới.
    insert into public.medication_schedules(pillbox_id,name,scheduled_time)
      select p_pillbox_id,d->>'name',(d->>'time')::time
      from jsonb_array_elements(p_rows) a(d) where d->>'id' is null;
  end if;
  return query select * from public.medication_schedules where pillbox_id=p_pillbox_id order by scheduled_time,id;
end; $fn$;
revoke all on function public.pillbox_sync(bigint,bigint,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.pillbox_sync(bigint,bigint,jsonb,jsonb) to service_role;

-- Đăng ký tài khoản mới.
create function public.pillbox_register(
    p_username text, p_full_name text, p_password text
)
returns table(registered boolean)
language plpgsql security invoker set search_path = '' as $$
begin
    -- Chỉ từ chối mật khẩu NULL hoặc rỗng, giữ nguyên khoảng trắng.
    if coalesce(length(btrim(p_username)),0) not between 1 and 50
       or coalesce(length(btrim(p_full_name)),0) not between 1 and 100
       or coalesce(p_password,'') = '' then
        raise exception 'Thông tin đăng ký không hợp lệ' using errcode='22023';
    end if;

    -- UNIQUE chặn trùng tên kể cả khi hai yêu cầu đến cùng lúc.
    insert into public.users(username, full_name, password_hash)
    values (btrim(p_username), btrim(p_full_name),
            -- Băm toàn bộ mật khẩu thành 64 ký tự hex trước khi dùng bcrypt.
            extensions.crypt(encode(extensions.digest(p_password,'sha256'),'hex'),
                                      extensions.gen_salt('bf', 12)))
    on conflict (username) do nothing;
    -- FOUND cho biết câu INSERT vừa rồi có tạo dòng mới hay không.
    return query select found;
end;
$$;
revoke all on function public.pillbox_register(text,text,text) from public, anon, authenticated;
grant execute on function public.pillbox_register(text,text,text) to service_role;

-- Đăng nhập bằng bcrypt. Mã phiên ngẫu nhiên (sid) trả về backend.
create function public.pillbox_login(p_username text, p_password text)
returns table(user_id bigint, full_name text, sid uuid)
language sql security invoker set search_path = '' as $$
  select u.id, u.full_name::text, gen_random_uuid()
  from public.users u
  where u.username = btrim(p_username) and p_password <> ''
    and extensions.crypt(encode(extensions.digest(p_password,'sha256'),'hex'),
                         u.password_hash) = u.password_hash;
$$;

-- 7. Bộ lập lịch. Node-RED gọi POST pillbox_due() mỗi 5 giây.
-- Trả cùng hai cột như flow đang dùng. Lặp lại trong phút không tạo thêm log.
-- Nút thử còi không đi qua hàm này nên không tạo cữ giả.
create function public.pillbox_due()
returns table(device_id text, minute_key text)
language plpgsql volatile security invoker set search_path = '' as $fn$
declare
    v_now timestamptz := statement_timestamp();
    v_local timestamp := date_trunc('minute', v_now at time zone 'Asia/Ho_Chi_Minh');
begin
    -- Đóng cữ kể cả khi không có bản tin từ ESP. Nhịp đầu sau khi khởi động
    -- lại cũng xử lý cữ còn chờ. Đúng thời điểm hết hạn vẫn cho phép mở nắp.
    with closed as (
      update public.medication_logs m
       set missed_at = m.alarm_at + make_interval(mins => response_window_minutes)
     where m.opened_at is null and m.missed_at is null
       and m.alarm_at + make_interval(mins => m.response_window_minutes) < v_now
       returning m.id,m.pillbox_id,m.scheduled_at,m.missed_at
    )
    -- Một SMS cho mỗi nhóm cữ. Không phát cảnh báo cũ khi khởi động lại.
    insert into public.notification_logs(pillbox_id,medication_log_id,recipient,status)
    select c.pillbox_id,min(c.id),u.phone_number,'queued'
    from closed c join public.pillboxes b on b.id=c.pillbox_id
    join public.users u on u.id=b.user_id
    where u.phone_number is not null and c.missed_at >= v_now - interval '5 minutes'
    group by c.pillbox_id,c.scheduled_at,u.phone_number;

    -- Chụp lịch một lần để lệnh và lịch sử ứng với cùng tập cữ.
    return query
    with due as materialized (
        select b.id as box_id, b.device_id, s.id as dose_id, s.name, c.on_time_minutes, c.response_window_minutes
        from public.medication_schedules s
        join public.pillboxes b on b.id = s.pillbox_id
        join public.pillbox_settings c on c.pillbox_id=b.id
        where s.scheduled_time = v_local::time
        for share of s
    ), recorded as (
        insert into public.medication_logs(pillbox_id,schedule_id,schedule_name,scheduled_at,alarm_at,on_time_minutes,response_window_minutes)
        select d.box_id,d.dose_id,d.name,v_local at time zone 'Asia/Ho_Chi_Minh',v_now,d.on_time_minutes,d.response_window_minutes
        from due d
        on conflict (pillbox_id,schedule_id,scheduled_at) do nothing
    )
    select distinct d.device_id::text, to_char(v_local,'YYYY-MM-DD HH24:MI')
    from due d;
end;
$fn$;

-- Đánh dấu tin đang gửi trước khi gọi gateway. Không gửi lại khi kết quả chưa rõ.
create or replace function public.pillbox_sms(
    p_user_id bigint default null, p_pillbox_id bigint default null)
returns table(log_id bigint, recipient text, alarm_time text, box_id bigint)
language plpgsql security invoker set search_path = '' as $fn$
declare v_id bigint; v_phone text;
begin
    update public.notification_logs set status='unknown',error_message='Gateway timeout'
      where status='pending' and dispatched_at < now()-interval '2 minutes';
    update public.notification_logs n set status='failed',error_message='Alert expired or cancelled'
      where n.status='queued' and not exists (
        select 1 from public.medication_logs m join public.pillboxes b on b.id=m.pillbox_id
        join public.users u on u.id=b.user_id where m.id=n.medication_log_id
        and m.missed_at >= now()-interval '5 minutes' and u.phone_number=n.recipient);
    if p_user_id is not null or p_pillbox_id is not null then
        select u.phone_number into v_phone from public.pillboxes b
          join public.users u on u.id=b.user_id
          where b.id=p_pillbox_id and u.id=p_user_id and u.phone_number is not null;
        if not found then raise exception 'Kiểm tra hộp và số nhận SMS' using errcode='42501'; end if;
        insert into public.notification_logs(pillbox_id,recipient,status,dispatched_at)
          values(p_pillbox_id,v_phone,'pending',now()) returning id into v_id;
    else
        select n.id into v_id from public.notification_logs n
          join public.pillboxes b on b.id=n.pillbox_id
          join public.users u on u.id=b.user_id and u.phone_number=n.recipient
          where n.status='queued' order by n.id limit 1 for update of n skip locked;
        if not found then return; end if;
        update public.notification_logs set status='pending',dispatched_at=now() where id=v_id;
    end if;
    return query select n.id,n.recipient::text,to_char(m.alarm_at at time zone 'Asia/Ho_Chi_Minh','HH24:MI'),n.pillbox_id
      from public.notification_logs n left join public.medication_logs m on m.id=n.medication_log_id where n.id=v_id;
end;
$fn$;
revoke all on function public.pillbox_sms(bigint,bigint) from public, anon, authenticated;
grant execute on function public.pillbox_sms(bigint,bigint) to service_role;

-- 8. DHT11. Nhận mã từ topic MQTT đã kiểm tra ở backend, không cần user_id.
-- Gửi lại cùng mẫu trả về ID ban đầu. Dữ liệu mâu thuẫn bị từ chối.
create function public.pillbox_temperature(
    p_device_id text, p_temperature_c numeric,
    p_measured_at timestamptz default now(), p_humidity_pct numeric default null
) returns bigint
language plpgsql security invoker set search_path = '' as $fn$
declare v_box bigint; v_id bigint; v_threshold numeric;
begin
    select b.id,c.temperature_threshold into v_box,v_threshold from public.pillboxes b
    join public.pillbox_settings c on c.pillbox_id=b.id where b.device_id=p_device_id;
    if not found then raise exception 'Mã hộp chưa đăng ký' using errcode='22023'; end if;
    insert into public.temperature_logs(pillbox_id,temperature_c,measured_at,humidity_pct,threshold_at_measurement)
    values(v_box,p_temperature_c,p_measured_at,p_humidity_pct,v_threshold)
    on conflict (pillbox_id,measured_at) do nothing returning id into v_id;
    if v_id is null then
        select id into v_id from public.temperature_logs
        where pillbox_id=v_box and measured_at=p_measured_at and temperature_c=p_temperature_c
            and humidity_pct is not distinct from p_humidity_pct;
        if not found then raise exception 'Mốc đo đã có dữ liệu khác' using errcode='23505'; end if;
    end if;
    return v_id;
end;
$fn$;

-- 9. ESP32 xác định lúc nắp chuyển từ đóng sang mở. Tính trễ theo giờ sự kiện.
-- Lấy nhóm cữ gần nhất đã reo trước khi mở. Không tìm ngược cữ cũ đã bị
-- cữ mới thay thế. Nếu MQTT đến sai thứ tự, giữ lần mở sớm nhất hợp lệ.
create function public.pillbox_lid_open(
    p_device_id text, p_opened_at timestamptz default now()
) returns table(updated_doses integer)
language plpgsql security invoker set search_path = '' as $fn$
declare v_box bigint; v_group timestamptz;
begin
    select id into v_box from public.pillboxes where device_id=p_device_id for update;
    if not found then raise exception 'Mã hộp chưa đăng ký' using errcode='22023'; end if;
    if p_opened_at is null or not isfinite(p_opened_at) then
        raise exception 'Thời điểm mở nắp không hợp lệ' using errcode='22023';
    end if;

    -- Chọn nhóm gần nhất trước khi xét hạn để không quay lại cữ cũ có hạn dài hơn.
    select m.scheduled_at into v_group from public.medication_logs m
     where m.pillbox_id=v_box and m.alarm_at <= p_opened_at
     order by m.alarm_at desc, m.scheduled_at desc limit 1;
    update public.medication_logs m set opened_at=p_opened_at, missed_at=null
     where m.pillbox_id=v_box and m.scheduled_at=v_group
       and m.alarm_at <= p_opened_at and p_opened_at <= m.alarm_at + make_interval(mins => m.response_window_minutes)
       and (m.opened_at is null or m.opened_at > p_opened_at);
    get diagnostics updated_doses = row_count;
    return next;
end;
$fn$;

-- Không mở RPC cho tài khoản frontend. Giữ chữ ký cụ thể để tránh cấp nhầm quyền.
revoke all on function public.pillbox_login(text,text), public.pillbox_due(),
    public.pillbox_temperature(text,numeric,timestamptz,numeric),
    public.pillbox_lid_open(text,timestamptz) from public, anon, authenticated;
grant execute on function public.pillbox_login(text,text), public.pillbox_due(),
    public.pillbox_temperature(text,numeric,timestamptz,numeric),
    public.pillbox_lid_open(text,timestamptz) to service_role;

-- 10. Dữ liệu bảng lịch sử NC4. Giữ thời gian mẫu đo để phân biệt mẫu cũ
-- với phép đo ngay khi mở. Nếu chưa có nhiệt độ thì vẫn trả dòng nhật ký.
create view public.pillbox_history with (security_invoker=true) as
select b.user_id, m.*, t.measured_at, t.temperature_c, t.humidity_pct, t.threshold_at_measurement, t.over_threshold
from public.medication_logs m
join public.pillboxes b on b.id=m.pillbox_id
left join lateral (
    select measured_at,temperature_c,humidity_pct,threshold_at_measurement,over_threshold from public.temperature_logs
    where pillbox_id=m.pillbox_id and measured_at <= coalesce(m.opened_at,m.alarm_at)
    order by measured_at desc limit 1
) t on true;

-- NC5: cộng từng loại trong tuần trước khi chia tỷ lệ. Không coi đang chờ
-- là bỏ cữ và không gán độ trễ 0 cho cữ chưa mở nắp.
create view public.pillbox_daily_stats with (security_invoker=true) as
select b.user_id, m.pillbox_id, (m.scheduled_at at time zone 'Asia/Ho_Chi_Minh')::date as local_date,
    count(*) filter (where m.status='on_time') as on_time_count,
    count(*) filter (where m.status='late') as late_count,
    count(*) filter (where m.status='missed') as missed_count,
    count(*) filter (where m.status='pending') as pending_count,
    avg(m.delay_minutes) as avg_delay_minutes
from public.medication_logs m join public.pillboxes b on b.id=m.pillbox_id
group by b.user_id, m.pillbox_id, (m.scheduled_at at time zone 'Asia/Ho_Chi_Minh')::date;
revoke all on public.pillbox_history,public.pillbox_daily_stats from public, anon, authenticated;
grant select on public.pillbox_history,public.pillbox_daily_stats to service_role;

notify pgrst, 'reload schema';
commit;
