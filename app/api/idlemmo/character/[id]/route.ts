import type { NextRequest} from "next/server";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { RateLimitError, getCharacterInfo, getCharacterPets } from "@/lib/idlemmo";
import { forwardIdleMmoRateLimitSnapshot, getIdleMmoRateLimitSnapshot } from "@/lib/idlemmo-rate-limit";
import { getUserIdlemmoToken } from "@/lib/services/auth-users.service";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const token = await getUserIdlemmoToken(session.user.id);
  if (!token) return NextResponse.json({ error: "No API token" }, { status: 400 });

  const { id } = await params;

  try {
    const [char, pets] = await Promise.all([
      getCharacterInfo(id, token),
      getCharacterPets(id, token),
    ]);

    const equippedPet = pets.find((p) => p.equipped) ?? null;

    const response = NextResponse.json({
      hashed_id: char.hashed_id,
      name: char.name,
      class: char.class,
      skills: char.skills,
      stats: char.stats,
      equipped_pet: equippedPet
        ? {
            id: equippedPet.id,
            name: equippedPet.custom_name ?? equippedPet.name,
            level: equippedPet.level,
            quality: equippedPet.quality,
            image_url: equippedPet.image_url,
            stats: equippedPet.stats,
            evolution: equippedPet.evolution,
          }
        : null,
    });
    forwardIdleMmoRateLimitSnapshot(await getIdleMmoRateLimitSnapshot(token), response);
    return response;
  } catch (e) {
    if (e instanceof RateLimitError) return e.toResponse();
    const msg = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
