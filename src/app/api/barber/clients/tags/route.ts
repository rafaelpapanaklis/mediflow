import { NextResponse } from "next/server";
import { createTag, listTags, tagsReady, TagError } from "@/lib/barber/etiquetas";
import { gateBarberClients, readJson, serverError } from "../_helpers";

export const dynamic = "force-dynamic";

// GET  /api/barber/clients/tags → { ready, tags: [{ id, name, color, clients }] }  (clients.view)
// POST /api/barber/clients/tags { name, color? } → la etiqueta nueva          (clients.edit)
export async function GET() {
  const gate = await gateBarberClients("clients.view");
  if ("response" in gate) return gate.response;
  try {
    const ready = await tagsReady();
    return NextResponse.json({ ready, tags: ready ? await listTags(gate.ctx) : [] });
  } catch (e) {
    return serverError("tags-list", e);
  }
}

export async function POST(req: Request) {
  const gate = await gateBarberClients("clients.edit");
  if ("response" in gate) return gate.response;
  try {
    const body = (await readJson(req)) as Record<string, unknown>;
    const tag = await createTag(gate.ctx, { name: body.name, color: body.color });
    return NextResponse.json({ tag }, { status: 201 });
  } catch (e) {
    if (e instanceof TagError) return NextResponse.json({ error: e.message }, { status: e.status });
    return serverError("tags-create", e);
  }
}
