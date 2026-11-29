-- Kasadan personel ödemesi: bordro kişisi + çalışılan gün
ALTER TABLE "CashAdvance" ADD COLUMN "payroll_employee_id" TEXT;
ALTER TABLE "CashAdvance" ADD COLUMN "worked_days" DECIMAL(5,2);

CREATE INDEX "CashAdvance_payroll_employee_id_idx" ON "CashAdvance"("payroll_employee_id");

ALTER TABLE "CashAdvance" ADD CONSTRAINT "CashAdvance_payroll_employee_id_fkey" FOREIGN KEY ("payroll_employee_id") REFERENCES "PayrollEmployee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
