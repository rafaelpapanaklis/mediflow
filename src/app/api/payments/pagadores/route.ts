// /api/payments/pagadores — «Paga otra persona» (ws1-t10): las personas que pagan
// por un paciente. Una sola lista: `ped_guardians` (tutores de pediatría,
// responsables de pago de ortodoncia y las que se den de alta aquí).
//
//   GET  ?patientId=…  → { activo, personas }             (billing.view)
//   POST { patientId, nombre, parentesco, relacion, telefono, correo, rfc, razonSocial, regimen, cp }
//                      → { persona }                      (cobrar, crear o editar facturas)
//
// clinicId SIEMPRE de la sesión; visibilidad por paciente antes de tocar nada.
// Sin sql/paga-otra-persona.sql: GET contesta `activo: false` y POST 409.

import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { logMutation } from "@/lib/audit";
import { nombreYParentesco, validarPersonaQuePaga } from "@/lib/invoices/pagadores";
import { crearPersonaQuePaga, estadoPagadores, personasQuePaganDelPaciente } from "@/lib/invoices/pagadores-db";
import { pacienteDeLaSesion } from "@/lib/invoices/pagadores-sesion";

export const dynamic = "force-dynamic";
const SIN_CACHE = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  const c = await pacienteDeLaSesion(req.nextUrl.searchParams.get("patientId"), "leer");
  if ("error" in c) return c.error;
  const { activo } = await estadoPagadores();
  const personas = activo ? await personasQuePaganDelPaciente(c.ctx.clinicId, c.patientId) : [];
  return NextResponse.json({ activo, personas }, { headers: SIN_CACHE });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const c = await pacienteDeLaSesion(body?.patientId, "escribir");
  if ("error" in c) return c.error;
  const v = validarPersonaQuePaga(body ?? {});
  if ("error" in v) return NextResponse.json({ error: v.error, campo: v.campo }, { status: 400 });
  const r = await crearPersonaQuePaga({ clinicId: c.ctx.clinicId, patientId: c.patientId, userId: c.ctx.userId, datos: v.datos });
  if ("error" in r) return NextResponse.json({ error: r.error }, { status: r.status });
  await logMutation({
    req, clinicId: c.ctx.clinicId, userId: c.ctx.userId,
    patientId: c.patientId,
    categoria: "dinero",
    texto: `Agregó a ${nombreYParentesco(r.persona.nombre, r.persona.parentescoTexto)} en «Paga otra persona»`,
    entityType: "ped-guardian", entityId: r.persona.id, action: "create",
    after: { patientId: c.patientId, fullName: r.persona.nombre, parentesco: v.datos.parentesco, relacion: v.datos.relacion || null, pagaOtraPersona: true, conFiscales: !!v.datos.fiscales.rfc },
  });
  revalidatePath(`/dashboard/patients/${c.patientId}`);
  return NextResponse.json({ persona: r.persona }, { headers: SIN_CACHE });
}
