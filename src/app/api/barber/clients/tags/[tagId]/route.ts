import { NextResponse } from "next/server";
import { deleteTag, TagError, updateTag } from "@/lib/barber/etiquetas";
import { gateBarberClients, readJson, serverError } from "../../_helpers";

export const dynamic = "force-dynamic";

// PATCH  /api/barber/clients/tags/[tagId] { name?, color? } → la etiqueta (clients.edit)
// DELETE /api/barber/clients/tags/[tagId] → la borra y la quita de sus clientes (clients.edit)
export async function PATCH(req: Request, props: { params: Promise<{ tagId: string }> }) {
  const gate = await gateBarberClients("clients.edit");
  if ("response" in gate) return gate.response;
  try {
    const { tagId } = await props.params;
    const body = (await readJson(req)) as Record<string, unknown>;
    return NextResponse.json({ tag: await updateTag(gate.ctx, tagId, { name: body.name, color: body.color }) });
  } catch (e) {
    if (e instanceof TagError) return NextResponse.json({ error: e.message }, { status: e.status });
    return serverError("tags-update", e);
  }
}

export async function DELETE(_req: Request, props: { params: Promise<{ tagId: string }> }) {
  const gate = await gateBarberClients("clients.edit");
  if ("response" in gate) return gate.response;
  try {
    const { tagId } = await props.params;
    await deleteTag(gate.ctx, tagId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof TagError) return NextResponse.json({ error: e.message }, { status: e.status });
    return serverError("tags-delete", e);
  }
}
