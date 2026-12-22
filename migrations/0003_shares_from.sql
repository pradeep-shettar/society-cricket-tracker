-- A subscriber who joined part-way through a quarter and shares only the
-- slots from this date on (chosen by the admin when adding them). NULL means
-- they share every slot of each quarter they're in.
ALTER TABLE subscribers ADD COLUMN shares_from TEXT
  CHECK (shares_from IS NULL OR (length(shares_from) = 10 AND shares_from GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'));
