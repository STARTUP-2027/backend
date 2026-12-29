BEGIN;
-- Build initial paths only when there are no published learning paths.
WITH paths AS (
 INSERT INTO learning_paths(id,slug,title,description,level)
 SELECT 'track-'||category, 'track-'||category, min(category_label),
 'Work through these courses in order. Your progress is saved after each lesson.',
 CASE WHEN count(distinct level)>1 THEN 'All Levels' ELSE min(level) END
 FROM courses WHERE is_published AND NOT EXISTS(SELECT 1 FROM learning_paths WHERE is_published)
 GROUP BY category ON CONFLICT DO NOTHING RETURNING id
), ordered AS (
 SELECT p.id,c.id course_id,
 row_number() over w n,lag(c.id) over w prev
 FROM paths p JOIN courses c ON 'track-'||c.category=p.id AND c.is_published
 WINDOW w AS (PARTITION BY p.id ORDER BY CASE WHEN c.level='All Levels' THEN 0 ELSE 1 END,c.title)
)
INSERT INTO learning_path_courses(path_id,course_id,order_index,prerequisite_course_id,unlock_rule)
SELECT id,course_id,n,prev,case when prev is null then 'always' else 'complete_previous' end FROM ordered;
-- Reuse published question content as practice only, never a certificate requirement.
WITH quiz AS (
 INSERT INTO lms_quizzes(id,title,description,time_limit_minutes,is_published)
 SELECT 'arena-practice','Practice assessment','Check your understanding with published arena questions.',10,true
 WHERE NOT EXISTS (select 1 from lms_quizzes where is_published)
 AND EXISTS(select 1 from arena_challenges where is_published and options->>correct_index is not null)
 ON CONFLICT DO NOTHING RETURNING id
)
INSERT INTO lms_quiz_questions(quiz_id,prompt,options,correct_answers,explanation,order_index)
SELECT q.id,a.question,a.options,jsonb_build_array(a.options->>a.correct_index),a.explanation,row_number() over(order by a.id)
FROM quiz q cross join arena_challenges a WHERE a.is_published AND a.options->>a.correct_index is not null;
COMMIT;
