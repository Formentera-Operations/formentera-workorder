-- Well Production Status captured with the Well Test on a well ticket: whether
-- the well can produce ("Operable") or not ("Inoperable") when the ticket is
-- filed. Chosen by the submitter from a dropdown — there is no Snowflake
-- source for it.
--
-- Nullable for the same reasons as the well test columns: tickets on
-- facilities, compressor stations and master meters have no well, and tickets
-- filed before this change have no value. Adding a nullable column without a
-- default is a metadata-only change, so it does not rewrite or lock the live
-- table.

ALTER TABLE "public"."Maintenance_Form_Submission"
  ADD COLUMN IF NOT EXISTS "Well_Production_Status" "text"
    CHECK ("Well_Production_Status" IN ('Operable', 'Inoperable'));

COMMENT ON COLUMN "public"."Maintenance_Form_Submission"."Well_Production_Status" IS 'Whether the well could produce when the ticket was filed: Operable or Inoperable';
