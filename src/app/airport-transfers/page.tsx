import { redirect } from "next/navigation";

export default function AirportTransfersRedirect() {
  redirect("/sgr?type=airport&transfer=1");
}
