import { redirect } from "next/navigation";

export default function AirportsRedirect() {
  redirect("/sgr?type=airport");
}
