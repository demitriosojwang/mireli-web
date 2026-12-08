import { redirect } from "next/navigation";

export default function RetiredHailAnalyticsRedirect() {
  redirect("/admin/bookings");
}
