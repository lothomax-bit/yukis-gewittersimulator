CREATE TABLE IF NOT EXISTS daily_stats (
  day TEXT NOT NULL,
  event TEXT NOT NULL,
  platform TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, event, platform)
);

CREATE INDEX IF NOT EXISTS idx_daily_stats_day ON daily_stats(day DESC);
