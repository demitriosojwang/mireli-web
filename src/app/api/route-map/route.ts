import { PASSENGER_TERMINUS } from "@/lib/passenger-terminus";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isPublishedStagePin } from "@/lib/stage-pin";

const MAX_STOPS = 240;

/**
 * Published SGR stops for the passenger map and stage browser. Keep stages
 * with withheld coordinates searchable without offering directions to them.
 */
export async function GET() {
  try {
    const stops = await db.routeStage.findMany({
      where: {
        order: { gt: 0 },
        fare: { gt: 0 },
        homeSurcharge: { gte: 0 },
        route: { is: { active: true, serviceKind: "sgr_feeder" } },
      },
      select: {
        id: true,
        name: true,
        lat: true,
        lng: true,
        order: true,
        fare: true,
        homeSurcharge: true,
        route: { select: { id: true, name: true, charterPrice: true } },
      },
      orderBy: [{ route: { name: "asc" } }, { order: "asc" }],
      take: MAX_STOPS,
    });

    const catalogue = stops.map((stop) => {
      const { lat, lng, ...stage } = stop;
      return {
        stage: { ...stage, routeId: stage.route.id, routeName: stage.route.name },
        pin: isPublishedStagePin(stop) ? { lat, lng } : null,
      };
    });

    return NextResponse.json({
      origin: PASSENGER_TERMINUS,
      stops: catalogue.flatMap(({ stage, pin }) => pin ? [{ ...stage, ...pin }] : []),
      unmappedStops: catalogue.flatMap(({ stage, pin }) => pin ? [] : [stage]),
    });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
      ? error.code
      : "UNKNOWN";
    console.error("route map failed", { code });
    return NextResponse.json({ error: "The route map is temporarily unavailable." }, { status: 503 });
  }
}
