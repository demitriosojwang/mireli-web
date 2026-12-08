import { redirect } from "next/navigation";

export default function DriverComplianceRedirect() {
  redirect("/admin/drivers?view=compliance");
}
