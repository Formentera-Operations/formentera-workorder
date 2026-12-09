-- Expose the Well Test values on workorder_ticket_summary so the Analysis tab
-- (Tickets list, CSV / Excel export) and the Pivot table can read them.
--
-- New columns, appended at the end of the view:
--   m."Well_Test_Oil_Rate"      -> well_test_oil_rate      (bbl/day)
--   m."Well_Test_Gas_Rate"      -> well_test_gas_rate      (mcf/day)
--   m."Well_Test_Water_Rate"    -> well_test_water_rate    (bbl/day)
--   m."Well_Test_Date"          -> well_test_date
--   m."Well_Test_Source"        -> well_test_source        (snowflake | manual)
--   m."Well_Production_Status"  -> well_production_status  (Operable | Inoperable)
--
-- CREATE OR REPLACE VIEW requires the existing column list, in its existing
-- order, to stay unchanged; new columns can only be appended. Everything above
-- the six new lines is the current definition, untouched. Replacing a view
-- keeps its owner and grants and does not touch any table data.

CREATE OR REPLACE VIEW "public"."workorder_ticket_summary" WITH ("security_invoker"='on') AS
 WITH "latest_dispatch" AS (
         SELECT "d_1"."id",
            "d_1"."ticket_id",
            "d_1"."maintenance_foreman",
            "d_1"."date_assigned",
            "d_1"."due_date",
            "d_1"."created_at",
            "d_1"."production_foreman",
            "d_1"."work_order_decision",
            "d_1"."ticket_status",
            "d_1"."self_dispatch_assignee",
            "d_1"."Estimate_Cost",
            "row_number"() OVER (PARTITION BY "d_1"."ticket_id" ORDER BY ("d_1"."Estimate_Cost" IS NOT NULL) DESC, "d_1"."date_assigned" DESC NULLS LAST, "d_1"."created_at" DESC, "d_1"."id" DESC) AS "rn"
           FROM "public"."Dispatch" "d_1"
        ), "latest_closeout" AS (
         SELECT "rc_1"."id",
            "rc_1"."ticket_id",
            "rc_1"."start_date",
            "rc_1"."repair_details",
            "rc_1"."repair_images",
            "rc_1"."vendor",
            "rc_1"."total_repair_cost",
            "rc_1"."date_completed",
            "rc_1"."final_status",
            "rc_1"."date_closed",
            "rc_1"."closed_by",
            "rc_1"."created_at",
            "rc_1"."created_by",
            "rc_1"."updated_at",
            "rc_1"."Work_Order_Type",
            "rc_1"."Priority_of_Issue",
            "rc_1"."AFE_Number",
            "rc_1"."Job_Category",
            "rc_1"."Job_Type_Primary",
            "row_number"() OVER (PARTITION BY "rc_1"."ticket_id" ORDER BY COALESCE("rc_1"."date_closed", "rc_1"."date_completed", "rc_1"."start_date", "rc_1"."created_at") DESC, "rc_1"."id" DESC) AS "rn"
           FROM "public"."Repairs_Closeout" "rc_1"
        )
 SELECT "m"."id" AS "ticket_id",
    "m"."Department" AS "department",
    "m"."Issue_Date" AS "issue_date",
    COALESCE("rc"."Work_Order_Type", "m"."Work_Order_Type") AS "work_order_type",
    COALESCE("d"."Estimate_Cost", "m"."Estimate_Cost") AS "Estimate_Cost",
    COALESCE("rc"."Priority_of_Issue", "m"."Priority_of_Issue") AS "priority_of_issue",
    "m"."Issue_Description" AS "issue_description",
    "m"."Location_Type" AS "location_type",
    "m"."Equipment_Type" AS "equipment_type",
    "m"."Equipment" AS "equipment_name",
    "m"."Asset" AS "asset",
    "m"."Area" AS "area",
    "m"."Field" AS "field",
    "m"."Route" AS "route",
    "m"."Well" AS "well",
    "m"."Facility" AS "facility",
    "m"."Ticket_Status" AS "ticket_status",
    "d"."work_order_decision",
    "d"."self_dispatch_assignee",
    "d"."production_foreman",
    "d"."maintenance_foreman",
    "d"."date_assigned",
    "d"."due_date",
    "rc"."final_status",
    "rc"."start_date" AS "repair_start_date",
    "rc"."repair_details",
    "rc"."vendor" AS "repair_vendor",
    "rc"."total_repair_cost",
    "rc"."date_completed" AS "repair_date_completed",
    "rc"."date_closed" AS "repair_date_closed",
    "rc"."closed_by",
    "vpd"."total_cost" AS "repair_cost",
    "m"."Created_by_Name" AS "created_by",
    "m"."Well_UNITID" AS "well_unitid",
    "rc"."AFE_Number" AS "afe_number",
    "rc"."Job_Category" AS "job_category",
    "rc"."Job_Type_Primary" AS "job_type_primary",
    "m"."Troubleshooting_Conducted" AS "troubleshooting_conducted",
    "m"."Self_Dispatch_Assignee" AS "ticket_self_dispatch_assignee",
    "m"."assigned_foreman",
    "m"."Created_by_Email" AS "created_by_email",
    "m"."Well_Test_Oil_Rate" AS "well_test_oil_rate",
    "m"."Well_Test_Gas_Rate" AS "well_test_gas_rate",
    "m"."Well_Test_Water_Rate" AS "well_test_water_rate",
    "m"."Well_Test_Date" AS "well_test_date",
    "m"."Well_Test_Source" AS "well_test_source",
    "m"."Well_Production_Status" AS "well_production_status"
   FROM ((("public"."Maintenance_Form_Submission" "m"
     LEFT JOIN "latest_dispatch" "d" ON ((("d"."ticket_id" = "m"."id") AND ("d"."rn" = 1))))
     LEFT JOIN "latest_closeout" "rc" ON ((("rc"."ticket_id" = "m"."id") AND ("rc"."rn" = 1))))
     LEFT JOIN "public"."vendor_payment_details" "vpd" ON (("vpd"."ticket_id" = "m"."id")))
  ORDER BY "m"."id";
