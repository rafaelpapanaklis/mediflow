import { NextResponse } from "next/server";
import { barberCanSeeClient } from "@/lib/barber/clients";
import { setClientTags, TagError } from "@/lib/barber/etiquetas";
import { gateBarberClients, readJson, serverError } from "../../_helpers";

export const dynamic = "force-dynamic";

/**
 * PUT { tagIds: string[] } — deja al cliente EXACTAMENTE con esas etiquetas
 * (las que no son de esta sede se ignoran). clients.edit + que quien lo
 * pide pueda ver a ese cliente (mismo recorte que su ficha).
 */
export async function PUT(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const gate = await gateBarberClients("clients.edit");
  if ("response" in gate) return gate.response;
  try {
    if (!(await barberCanSeeClient(gate.ctx, params.id))) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    const body = await readJson(req);
    return NextResponse.json({ tags: await setClientTags(gate.ctx, params.id, body.tagIds) });
  } catch (e) {
    if (e instanceof TagError) return NextResponse.json({ error: e.message }, { status: e.status });
    return serverError("tags-set", e);
  }
}
