BEGIN;

ALTER TABLE hackathon_registrations
  ADD COLUMN IF NOT EXISTS alias_id UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS hackathon_questions (
  hackathon_id TEXT REFERENCES hackathons(id) ON DELETE CASCADE,
  position INTEGER CHECK (position > 0),
  prompt TEXT NOT NULL,
  choices TEXT[] NOT NULL CHECK (cardinality(choices) = 4),
  correct INTEGER NOT NULL CHECK (correct BETWEEN 0 AND 3),
  PRIMARY KEY (hackathon_id, position)
);

CREATE TABLE IF NOT EXISTS hackathon_answers (
  hackathon_id TEXT,
  user_id UUID,
  position INTEGER,
  choice INTEGER NOT NULL CHECK (choice BETWEEN 0 AND 3),
  points INTEGER NOT NULL CHECK (points IN (0,100)),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (hackathon_id, user_id, position),
  FOREIGN KEY (hackathon_id, user_id) REFERENCES hackathon_registrations ON DELETE CASCADE,
  FOREIGN KEY (hackathon_id, position) REFERENCES hackathon_questions ON DELETE CASCADE
);

-- Give previously scheduled events a starter round. Leave authored rounds intact.
INSERT INTO hackathon_questions (hackathon_id, position, prompt, choices, correct)
SELECT h.id, q.* FROM hackathons h CROSS JOIN (VALUES
 (1,'A queue receives 85 jobs/s. Three workers each process 25 jobs/s. How many jobs accumulate in one minute?',ARRAY['10','150','600','900'],2),
 (2,'Which database constraint prevents two reservations for the same seat at the same show?',ARRAY['UNIQUE(show_id, seat_id)','UNIQUE(show_id)','NOT NULL on seat_id','A foreign key on show_id'],0),
 (3,'What is the fewest edges in a connected undirected graph with 32 vertices?',ARRAY['16','32','496','31'],3),
 (4,'A cache serves 80% of requests in 5 ms. The remaining requests take 105 ms each. What is mean latency?',ARRAY['20 ms','25 ms','55 ms','85 ms'],1),
 (5,'A sorted array contains 1,024 distinct keys. Which search guarantees at most 11 key comparisons using three-way comparisons?',ARRAY['Linear search','Random sampling','Binary search','Jump search with stride 32'],2)
) q(position,prompt,choices,correct)
WHERE NOT EXISTS (SELECT 1 FROM hackathon_questions WHERE hackathon_id=h.id)
ON CONFLICT DO NOTHING;

COMMIT;
