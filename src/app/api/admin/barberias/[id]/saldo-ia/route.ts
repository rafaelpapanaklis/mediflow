import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { getAdminSession } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { abonarSaldoIa, descontarSaldoIa } from "@/lib/barber/saldo-ia";
import { cambiarEstadoMonedero, estadoSaldoIa, speiPendientes } from "@/lib/barber/saldo-ia-panel";
import { confirmarSpei, rechazarSpei, SaldoIaError } from "@/lib/barber/saldo-ia-recarga";
import { AJUSTE_ADMIN_MAX_CENTS } from "@/lib/barber/saldo-ia-core";

// ═══════════════════════════════════════════════════════════════════════
// GET  /api/admin/barberias/[id]/saldo-ia — saldo, recargas, consumo y
//      avisos SPEI en revisión de la barbería (de su RAÍZ si [id] es sede).
// POST /api/admin/barberias/[id]/saldo-ia — { accion, … }:
//      confirmar_spei { topupId } · rechazar_spei { topupId, motivo } ·
//      ajustar { cents (±), nota, clave } · suspender · reactivar
//
// Solo admins de DaleControl (getAdminSession, sesión en BD con
// revocación), igual que el resto de /api/admin/barberias. Los ajustes
// llevan tope (±$50,000, como el dental) y una clave de idempotencia del
// formulario: el doble clic no ajusta dos veces.
// ═══════════════════════════════════════════════════════════════════════
export const dynamic = "force-dynamic";

const repetido = "Ese ajuste ya se había aplicado (misma clave). Recarga la tarjeta y revisa el saldo antes de volver a ajustar.";

async function raizDe(id: string): Promise<string | null> {
  const shop = await prisma.barbershop.findUnique({ where: { id }, select: { id: true, parentId: true } });
  return shop ? (shop.parentId ?? shop.id) : null;
}

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  if (!(await getAdminSession())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const rootId = await raizDe(id);
    if (!rootId) return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });
    const estado = await estadoSaldoIa(rootId, { crear: false });
    return NextResponse.json({ ...estado, speiPendientes: await speiPendientes(rootId) });
  } catch (err) {
    console.error("GET /api/admin/barberias/[id]/saldo-ia error:", err);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const admin = await getAdminSession();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Cuerpo inválido" }, { status: 400 });
  const adminId = admin.user.id;
  try {
    const rootId = await raizDe(id);
    if (!rootId) return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });
    const accion = String(body.accion ?? "");
    const topupId = typeof body.topupId === "string" ? body.topupId : "";

    if (accion === "confirmar_spei") {
      const r = await confirmarSpei({ topupId, rootId, adminId });
      return NextResponse.json({ ok: true, ...r });
    }
    if (accion === "rechazar_spei") {
      const ok = await rechazarSpei({ topupId, rootId, adminId, motivo: String(body.motivo ?? "").trim() });
      return NextResponse.json({ ok });
    }
    if (accion === "ajustar") {
      const cents = Number(body.cents);
      const nota = String(body.nota ?? "").trim().slice(0, 200);
      const clave = typeof body.clave === "string" && body.clave.trim() ? body.clave.trim().slice(0, 80) : randomUUID();
      if (!Number.isInteger(cents) || cents === 0 || Math.abs(cents) > AJUSTE_ADMIN_MAX_CENTS) {
        return NextResponse.json({ error: `El ajuste debe ser distinto de 0 y de hasta $${AJUSTE_ADMIN_MAX_CENTS / 100} MXN.` }, { status: 400 });
      }
      if (nota.length < 3) return NextResponse.json({ error: "Escribe el motivo del ajuste." }, { status: 400 });
      const referencia = `admin:${clave}`;
      const metadata = { nota, adminEmail: admin.user.email };
      if (cents > 0) {
        const r = await abonarSaldoIa({ rootId, cents, fuente: "ADMIN", referencia, metadata, createdByUserId: adminId });
        // Clave repetida = ese ajuste YA estaba aplicado: se dice, no se finge éxito
        // (si el admin cambió el monto, el nuevo NO se aplicó).
        if (!r.abonado) return NextResponse.json({ error: repetido, saldoCents: r.saldoCents }, { status: 409 });
        return NextResponse.json({ ok: true, aplicado: true, saldoCents: r.saldoCents });
      }
      const r = await descontarSaldoIa({ rootId, cents: -cents, referencia, metadata, createdByUserId: adminId });
      if (!r.ok && r.motivo === "insuficiente") {
        return NextResponse.json({ error: "No se puede dejar el saldo en negativo.", saldoCents: r.saldoCents }, { status: 400 });
      }
      if (!r.ok) return NextResponse.json({ error: repetido, saldoCents: r.saldoCents }, { status: 409 });
      return NextResponse.json({ ok: true, aplicado: true, saldoCents: r.saldoCents });
    }
    if (accion === "suspender" || accion === "reactivar") {
      const ok = await cambiarEstadoMonedero(rootId, accion === "suspender" ? "SUSPENDED" : "ACTIVE");
      return NextResponse.json({ ok });
    }
    return NextResponse.json({ error: "Acción desconocida" }, { status: 400 });
  } catch (err) {
    if (err instanceof SaldoIaError) return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    console.error("POST /api/admin/barberias/[id]/saldo-ia error:", err);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
