-- Expose the Well Test values on workorder_ticket_list (the view behind the
-- Maintenance and My Tickets lists), matching what workorder_ticket_summary
-- got in the previous migration, so both views carry the same well test data.
--
-- New columns, appended at the end of the view, under the same names as on
-- Maintenance_Form_Submission (this view keeps the table's column names):
--   "Well_Test_Oil_Rate"      (bbl/day)
--   "Well_Test_Gas_Rate"      (mcf/day)
--   "Well_Test_Water_Rate"    (bbl/day)
--   "Well_Test_Date"
--   "Well_Test_Source"        (snowflake | manual)
--   "Well_Production_Status"  (Operable | Inoperable)
--
-- CREATE OR REPLACE VIEW requires the existing column list, in its existing
-- order, to stay unchanged; new columns can only be appended. Everything else
-- is the current definition, untouched. Replacing a view keeps its owner and
-- grants and does not touch any table data.

CREATE OR REPLACE VIEW "public"."workorder_ticket_list" WITH ("security_invoker"='on') AS
 SELECT "t"."id",
    "t"."Department",
    "t"."Issue_Date",
    "t"."Location_Type",
    "t"."Field",
    "t"."Route",
    "t"."Facility",
    "t"."Equipment_Type",
    "t"."Equipment",
    "t"."Issue_Description",
    "t"."Troubleshooting_Conducted",
    "t"."Contacted_Vendor",
    "t"."Priority_of_Issue",
    "t"."Issue_Photos",
    "t"."Well",
    "t"."Created_by_Email",
    "t"."Created_by_Name",
    "t"."Ticket_Status",
    "t"."Asset",
    "t"."Area",
    "t"."Work_Order_Type",
    "t"."Self_Dispatch_Assignee",
    "t"."Estimate_Cost",
    "t"."assigned_foreman",
    "ld"."latest_dispatch_created_at",
    "lrc"."latest_closeout_ts",
    GREATEST(COALESCE("ld"."latest_dispatch_created_at", '1970-01-01 00:00:00+00'::timestamp with time zone), COALESCE("lrc"."latest_closeout_ts", '1970-01-01 00:00:00+00'::timestamp with time zone), COALESCE("t"."Issue_Date", '1970-01-01 00:00:00+00'::timestamp with time zone)) AS "last_activity_ts",
    "t"."Well_Test_Oil_Rate",
    "t"."Well_Test_Gas_Rate",
    "t"."Well_Test_Water_Rate",
    "t"."Well_Test_Date",
    "t"."Well_Test_Source",
    "t"."Well_Production_Status"
   FROM (("public"."Maintenance_Form_Submission" "t"
     LEFT JOIN LATERAL ( SELECT "d"."created_at" AS "latest_dispatch_created_at"
           FROM "public"."Dispatch" "d"
          WHERE ("d"."ticket_id" = "t"."id")
          ORDER BY "d"."created_at" DESC, "d"."id" DESC
         LIMIT 1) "ld" ON (true))
     LEFT JOIN LATERAL ( SELECT "max"(GREATEST(COALESCE("rc2"."updated_at", '1970-01-01 00:00:00+00'::timestamp with time zone), COALESCE("rc2"."created_at", '1970-01-01 00:00:00+00'::timestamp with time zone))) AS "latest_closeout_ts"
           FROM "public"."Repairs_Closeout" "rc2"
          WHERE ("rc2"."ticket_id" = "t"."id")) "lrc" ON (true));
