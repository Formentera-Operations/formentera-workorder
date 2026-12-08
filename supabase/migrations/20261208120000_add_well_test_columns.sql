-- Well test snapshot captured on a ticket when it is filed against a well.
--
-- The new-ticket form pre-fills these from the well's latest valid production
-- test in Snowflake (FO_PRODUCTION_DB.GOLD_PRODUCTION.FCT_WELL_TEST) and the
-- submitter can correct them, or type them in when no test is on file. Storing
-- them here keeps what the well was making when the ticket was filed, even
-- after newer tests arrive.
--
-- All columns are nullable: tickets on facilities, compressor stations and
-- master meters have no well test, and neither do tickets filed before this
-- change. Adding nullable columns without a default is a metadata-only change,
-- so it does not rewrite or lock the live table.

ALTER TABLE "public"."Maintenance_Form_Submission"
  ADD COLUMN IF NOT EXISTS "Well_Test_Oil_Rate" numeric(12,2) CHECK ("Well_Test_Oil_Rate" >= 0),
  ADD COLUMN IF NOT EXISTS "Well_Test_Gas_Rate" numeric(12,2) CHECK ("Well_Test_Gas_Rate" >= 0),
  ADD COLUMN IF NOT EXISTS "Well_Test_Water_Rate" numeric(12,2) CHECK ("Well_Test_Water_Rate" >= 0),
  ADD COLUMN IF NOT EXISTS "Well_Test_Date" date,
  ADD COLUMN IF NOT EXISTS "Well_Test_Source" "text" CHECK ("Well_Test_Source" IN ('snowflake', 'manual'));

COMMENT ON COLUMN "public"."Maintenance_Form_Submission"."Well_Test_Oil_Rate" IS 'Well test oil rate, bbl/day';
COMMENT ON COLUMN "public"."Maintenance_Form_Submission"."Well_Test_Gas_Rate" IS 'Well test gas rate, mcf/day';
COMMENT ON COLUMN "public"."Maintenance_Form_Submission"."Well_Test_Water_Rate" IS 'Well test water rate, bbl/day';
COMMENT ON COLUMN "public"."Maintenance_Form_Submission"."Well_Test_Date" IS 'Date of the well test the rates came from';
COMMENT ON COLUMN "public"."Maintenance_Form_Submission"."Well_Test_Source" IS 'snowflake = rates unchanged from the latest test on file; manual = typed or corrected by a user';
