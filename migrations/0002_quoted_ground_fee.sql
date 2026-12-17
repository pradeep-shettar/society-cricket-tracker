-- The ground fee quoted to outside teams for one match day (e.g. ₹5,000 when
-- the ground really charges ₹3,000). Outside teams pay an equal share of it;
-- the difference goes to the club fund. NULL when no outside team plays.
ALTER TABLE match_days ADD COLUMN quoted_ground_fee_paise INTEGER CHECK (quoted_ground_fee_paise >= 0);
