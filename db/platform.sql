BEGIN;
CREATE TABLE IF NOT EXISTS platform_products (
 id text primary key check(id in ('learn','ad')),name text not null, amount integer not null check(amount>0), description text not null
);
INSERT INTO platform_products VALUES
('learn','All-access membership',10000,'Every course, guided practice, assessments and completion certificates.'),
('ad','Sponsored placement',100000,'One sponsored link in the course catalog. Reviewed by the platform admin before publication.')
ON CONFLICT(id) DO UPDATE SET amount=excluded.amount;
CREATE TABLE IF NOT EXISTS platform_memberships (
 user_id uuid references users(id) on delete cascade, product text references platform_products(id),
 subscription_id text unique, status text not null default 'pending', until_at timestamptz,
 cancel_pending boolean not null default false, updated_at timestamptz default now(),
 primary key(user_id,product)
);
CREATE TABLE IF NOT EXISTS platform_ads (
 user_id uuid primary key references users(id) on delete cascade,
 headline text not null, copy text not null, target text not null, state text not null default 'pending' check(state in ('pending','approved','rejected')),
 updated_at timestamptz not null default now()
);
CREATE TABLE IF NOT EXISTS platform_reviews (
 user_id uuid references users(id) on delete cascade,course_id text references courses(id) on delete cascade,
 rating integer not null check(rating between 1 and 5),body text not null,updated_at timestamptz default now(), primary key(user_id,course_id)
);
CREATE TABLE IF NOT EXISTS platform_activity (
 user_id uuid references users(id) on delete cascade, day date default current_date,primary key(user_id,day)
);
CREATE TABLE IF NOT EXISTS platform_points (
 user_id uuid references users(id) on delete cascade, kind text, item text, points int not null,created_at timestamptz default now(),primary key(user_id,kind,item)
);
CREATE OR REPLACE FUNCTION academy_reward() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE uid uuid:=new.user_id; delta integer:=0; item text; streak_days int;
BEGIN
 IF TG_TABLE_NAME='lesson_progress' THEN item:=new.lesson_id; delta:=100;
 ELSIF TG_TABLE_NAME='enrollments' THEN item:=new.course_id;delta:=50;
 ELSIF TG_TABLE_NAME='user_dsa_progress' THEN IF NOT new.is_solved THEN RETURN new;END IF;item:=new.problem_id;delta:=25;
 ELSIF TG_TABLE_NAME='arena_submissions' THEN IF NOT new.is_correct THEN RETURN new; END IF;item:=new.challenge_id;delta:=new.xp_awarded;
 ELSIF TG_TABLE_NAME='lms_quiz_attempts' THEN IF NOT new.passed THEN RETURN new; END IF;item:=new.quiz_id;delta:=50;
 ELSE item:=new.id::text; END IF;
 PERFORM 1 FROM users WHERE id=uid FOR UPDATE;
 INSERT INTO platform_points VALUES(uid,TG_TABLE_NAME,item,delta,now()) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN new; END IF;
 INSERT INTO platform_activity(user_id) VALUES(uid) ON CONFLICT DO NOTHING;
 SELECT count(*) INTO streak_days FROM (select day,current_date-(row_number() over(order by day desc)::integer-1) expected from platform_activity where user_id=uid) s WHERE day=expected;
 UPDATE users SET streak=streak_days,xp=xp+delta WHERE id=uid;
 WITH earned AS (
 INSERT INTO user_achievements(user_id,achievement_id)
 SELECT uid,id FROM achievements WHERE milestone_target<=CASE id
 WHEN 'ach-first-enroll' THEN (select count(*) from enrollments where user_id=uid)
 WHEN 'ach-first-lesson' THEN (select count(*) from lesson_progress where user_id=uid)
 WHEN 'ach-module-5' THEN (select count(*) from lesson_progress where user_id=uid)
 WHEN 'ach-dsa-hunter' THEN (select count(*) from user_dsa_progress where user_id=uid and is_solved)
 WHEN 'ach-arena-victor' THEN (select count(distinct challenge_id) from arena_submissions where user_id=uid and is_correct)
 WHEN 'ach-note-architect' THEN (select count(*) from user_notes where user_id=uid)
 WHEN 'ach-streak-14' THEN streak_days
 WHEN 'ach-course-grad' THEN (select count(*) from certificates where user_id=uid)
 ELSE 0 END ON CONFLICT DO NOTHING RETURNING achievement_id)
 UPDATE users SET xp=xp+coalesce((SELECT sum(xp_reward) FROM achievements JOIN earned ON achievement_id=id),0) WHERE id=uid;
 RETURN new;
END $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['enrollments','lesson_progress','user_dsa_progress','arena_submissions','lms_quiz_attempts','user_notes','certificates'] LOOP
 EXECUTE format('DROP TRIGGER IF EXISTS academy_reward ON %I',t);
 EXECUTE format('CREATE TRIGGER academy_reward AFTER INSERT %s ON %I FOR EACH ROW EXECUTE FUNCTION academy_reward()',case when t='user_dsa_progress' then 'OR UPDATE OF is_solved' else '' end,t);
 END LOOP;
END $$;
COMMIT;
